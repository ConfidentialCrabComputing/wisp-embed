import { utf8 } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { idempotentMethods, maxCounter, maxRequestPlaintext, refreshMs } from "@usewisp/embed-protocol/channelConstants";
import { encodeRequestPayload } from "@usewisp/embed-protocol/channelFrames";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { requestPaddedLength } from "@usewisp/embed-protocol/channelSeal";
import { closedError } from "./channelFailure.js";
import type { ChannelFailure, HandshakeFailure } from "./channelFailure.js";
import { handshake } from "./channelHandshake.js";
import type { EstablishedChannel, HandshakeSettings } from "./channelHandshake.js";
import { abortable, serviceOrigin } from "./channelService.js";
import { sendTunnel } from "./tunnelRequest.js";
import type { TunnelLease } from "./tunnelRequest.js";
import { embedVerifier } from "./verifyHandshake.js";

export type ChannelStatus = "active" | "attestationFailed";

export interface ChannelOptions {
  serviceURL: string;
  verification?: "off";
  fetch?: typeof fetch;
  now?: () => number;
  generation?: () => number;
  onAttestationFailed?: () => void;
}

export interface ChannelRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body?: Uint8Array | string;
  signal?: AbortSignal;
  onSent?: () => void;
  bind?: (channelID: string) => Promise<Record<string, string>>;
}

export interface Channel {
  request: (request: ChannelRequest) => Promise<Response | ChannelFailure>;
  status: () => ChannelStatus;
  close: () => void;
}

interface LiveChannel {
  channelID: string;
  keys: ChannelKeys | undefined;
  createdAt: number;
  generation: number;
  nextCounter: number;
  users: number;
  retired: boolean;
}

const maxSends = 3;

export const refreshAheadMs = 60_000;

function payloadOf(request: ChannelRequest, bound: Record<string, string> = {}): Bytes {
  const headers = Object.fromEntries(Object.entries({ ...request.headers, ...bound }).map(([name, value]) => [name.toLowerCase(), value]));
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
 * never used again, and the first request after that opens a new one. From
 * one minute before that age, a request starts the next handshake in the
 * background and still uses the current channel, which is retired once the
 * next one is ready; a background handshake that fails is not tried again
 * for that channel. A
 * failed verification stops the instance for good; a handshake that did not
 * complete fails the requests that waited, and a busy retry time refuses new
 * handshakes until it. counter_too_old, unknown_channel and bad_frame resend
 * an idempotent request, three sends in all; the last two discard the
 * channel if it is still current. A retired channel keeps its keys until its
 * last response has ended. A request that binds itself to its channel asks
 * for its bound headers on every send, so a resend on a new channel carries
 * that channel's; a binding that fails is channelFailed.
 */
export function createChannel(options: ChannelOptions): Channel {
  const fetcher = options.fetch ?? globalThis.fetch;
  const outerFetch = (url: string, init: RequestInit) => fetcher(url, init);
  const settings: HandshakeSettings = {
    origin: serviceOrigin(options.serviceURL, options.verification),
    verification: options.verification ?? embedVerifier(outerFetch),
    fetch: outerFetch,
    now: options.now ?? (() => Date.now()),
  };
  const generation = options.generation ?? (() => 0);
  const closing = new AbortController();
  let current: LiveChannel | undefined;
  let handshaking: Promise<EstablishedChannel | HandshakeFailure> | undefined;
  let handshakeRetryAt: number | undefined;
  let attestationFailed = false;
  let refreshedAheadFor: string | undefined;

  const stale = (channel: LiveChannel) => channel.retired || channel.generation < generation() || settings.now() - channel.createdAt >= refreshMs || channel.nextCounter > maxCounter;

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
    return { channelID: channel.channelID, keys, counter, release, usable: () => !attestationFailed && !stale(channel) };
  };

  const startHandshake = () => {
    const startedFor = generation();
    return handshake(settings, closing.signal).then((outcome) => {
      handshaking = undefined;
      handshakeRetryAt = undefined;
      if (!("failure" in outcome)) {
        if (!closing.signal.aborted && startedFor >= generation()) {
          if (current) {
            retire(current);
          }
          current = { ...outcome, generation: startedFor, nextCounter: 0, users: 0, retired: false };
        }
      } else if (outcome.failure === "attestationFailed") {
        attestationFailed = true;
        options.onAttestationFailed?.();
      } else {
        handshakeRetryAt = outcome.retryAt;
      }
      return outcome;
    });
  };

  const acquire = async (stop: AbortSignal): Promise<TunnelLease | ChannelFailure> => {
    for (;;) {
      if (attestationFailed) {
        return { failure: "attestationFailed" };
      }
      if (current && stale(current)) {
        retire(current);
      }
      if (current?.keys) {
        if (!handshaking && refreshedAheadFor !== current.channelID && settings.now() - current.createdAt >= refreshMs - refreshAheadMs) {
          refreshedAheadFor = current.channelID;
          handshaking = startHandshake();
          void handshaking.catch(() => undefined);
        }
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
      const unbound = payloadOf(request);
      if (requestPaddedLength(unbound.length) > maxRequestPlaintext) {
        return { failure: "tooLarge" };
      }
      const resendable = idempotentMethods.includes(request.method.toUpperCase());
      let sends = 0;
      for (;;) {
        const leased = await acquire(stop);
        if ("failure" in leased) {
          return leased;
        }
        let payload = unbound;
        if (request.bind) {
          try {
            payload = payloadOf(request, await abortable(request.bind(leased.channelID), stop));
          } catch {
            leased.release();
            stop.throwIfAborted();
            return { failure: "channelFailed" };
          }
          if (requestPaddedLength(payload.length) > maxRequestPlaintext) {
            leased.release();
            return { failure: "tooLarge" };
          }
        }
        const outcome = await sendTunnel(settings, leased, payload, stop, request.onSent);
        if ("unsent" in outcome) {
          continue;
        }
        sends += 1;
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
    status: () => {
      if (attestationFailed) {
        return "attestationFailed";
      }
      return "active";
    },
    close: () => {
      closing.abort(closedError());
      if (current) {
        retire(current);
      }
    },
  };
}
