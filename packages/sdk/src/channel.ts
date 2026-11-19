import { utf8 } from "@wisp-embed/protocol/channelBytes";
import type { Bytes } from "@wisp-embed/protocol/channelBytes";
import { idempotentMethods, maxCounter, refreshMs } from "@wisp-embed/protocol/channelConstants";
import { encodeRequestPayload } from "@wisp-embed/protocol/channelFrames";
import type { ChannelKeys } from "@wisp-embed/protocol/channelKeys";
import { closedError } from "./channelFailure.js";
import type { ChannelFailure, HandshakeFailure } from "./channelFailure.js";
import { handshake } from "./channelHandshake.js";
import type { EstablishedChannel, HandshakeSettings, Verification } from "./channelHandshake.js";
import { abortable, serviceOrigin } from "./channelService.js";
import { sendTunnel } from "./tunnelRequest.js";
import type { TunnelLease } from "./tunnelRequest.js";

export interface ChannelOptions {
  serviceURL: string;
  verification: Verification;
  fetch?: typeof fetch;
  now?: () => number;
}

export interface ChannelRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Uint8Array | string;
  signal?: AbortSignal;
}

export interface Channel {
  request: (request: ChannelRequest) => Promise<Response | ChannelFailure>;
  close: () => void;
}

interface LiveChannel {
  channelID: string;
  keys: ChannelKeys | undefined;
  createdAt: number;
  nextCounter: number;
  users: number;
  retired: boolean;
}

const maxSends = 3;

function payloadOf(request: ChannelRequest): Bytes {
  const headers = Object.fromEntries(Object.entries(request.headers).map(([name, value]) => [name.toLowerCase(), value]));
  let body = request.body ?? new Uint8Array(0);
  if (typeof body === "string") {
    body = utf8(body);
  }
  return encodeRequestPayload({ method: request.method, path: request.path, headers }, body);
}

/*
 * The client side of the encrypted channel (sections 8.2 and 9). Requests
 * that need a channel share one handshake; a caller's signal ends only its
 * own wait. A channel REFRESH old by the wall clock, or out of counters, is
 * never used again, and the first request after that opens a new one. A
 * failed verification stops the instance for good; a handshake that did not
 * complete fails the requests that waited, and a busy retry time refuses new
 * handshakes until it. counter_too_old, unknown_channel and bad_frame resend
 * an idempotent request, three sends in all; the last two discard the
 * channel if it is still current. A retired channel keeps its keys until its
 * last response has ended.
 */
export function createChannel(options: ChannelOptions): Channel {
  const fetcher = options.fetch ?? globalThis.fetch;
  const settings: HandshakeSettings = {
    origin: serviceOrigin(options.serviceURL, options.verification),
    verification: options.verification,
    fetch: (url, init) => fetcher(url, init),
    now: options.now ?? (() => Date.now()),
  };
  const closing = new AbortController();
  let current: LiveChannel | undefined;
  let handshaking: Promise<EstablishedChannel | HandshakeFailure> | undefined;
  let handshakeRetryAt: number | undefined;
  let attestationFailed = false;

  const dropUnusedKeys = (channel: LiveChannel) => {
    if (channel.retired && channel.users === 0) {
      channel.keys = undefined;
    }
  };

  const retire = (channel: LiveChannel) => {
    channel.retired = true;
    if (current === channel) {
      current = undefined;
    }
    dropUnusedKeys(channel);
  };

  const lease = (channel: LiveChannel, keys: ChannelKeys): TunnelLease => {
    const counter = channel.nextCounter;
    channel.nextCounter += 1;
    channel.users += 1;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        channel.users -= 1;
        dropUnusedKeys(channel);
      }
    };
    return { channelID: channel.channelID, keys, counter, release };
  };

  const startHandshake = () =>
    handshake(settings, closing.signal).then((outcome) => {
      handshaking = undefined;
      handshakeRetryAt = undefined;
      if (!("failure" in outcome)) {
        if (!closing.signal.aborted) {
          current = { ...outcome, nextCounter: 0, users: 0, retired: false };
        }
      } else if (outcome.failure === "attestationFailed") {
        attestationFailed = true;
      } else {
        handshakeRetryAt = outcome.retryAt;
      }
      return outcome;
    });

  const acquire = async (stop: AbortSignal): Promise<TunnelLease | ChannelFailure> => {
    for (;;) {
      if (attestationFailed) {
        return { failure: "attestationFailed" };
      }
      if (current && (settings.now() - current.createdAt >= refreshMs || current.nextCounter > maxCounter)) {
        retire(current);
      }
      if (current?.keys) {
        return lease(current, current.keys);
      }
      if (handshakeRetryAt !== undefined && settings.now() < handshakeRetryAt) {
        return { failure: "channelFailed", retryAt: handshakeRetryAt };
      }
      handshaking ??= startHandshake();
      const outcome = await abortable(handshaking, stop);
      if ("failure" in outcome) {
        return outcome;
      }
    }
  };

  return {
    request: async (request) => {
      const stop = AbortSignal.any([closing.signal, request.signal].filter((signal) => signal !== undefined));
      stop.throwIfAborted();
      const payload = payloadOf(request);
      const resendable = idempotentMethods.includes(request.method.toUpperCase());
      for (let sends = 1; ; sends += 1) {
        const leased = await acquire(stop);
        if ("failure" in leased) {
          return leased;
        }
        const outcome = await sendTunnel(settings, leased, payload, stop);
        if (!("rejected" in outcome)) {
          return outcome;
        }
        if (outcome.rejected !== "counter_too_old" && current?.channelID === leased.channelID) {
          retire(current);
        }
        if (!resendable) {
          return { failure: "requestRejected" };
        }
        if (sends === maxSends) {
          return { failure: "channelFailed" };
        }
      }
    },
    close: () => {
      closing.abort(closedError());
      if (current) {
        retire(current);
      }
    },
  };
}
