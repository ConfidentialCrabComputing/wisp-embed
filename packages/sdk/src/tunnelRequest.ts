import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { channelErrorStatuses, tunnelErrors, tunnelPathPrefix } from "@usewisp/embed-protocol/channelConstants";
import { sealRequest } from "@usewisp/embed-protocol/channelFrames";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { retryAtFrom } from "@usewisp/embed-protocol/channelRetryAfter";
import { withRetryAt } from "./channelFailure.js";
import type { ChannelFailure } from "./channelFailure.js";
import { abortable, boundedText, errorCode, mediaType, outerRequest } from "./channelService.js";
import type { ServiceSettings } from "./channelService.js";
import { readFrames } from "./tunnelStream.js";

export interface TunnelLease {
  channelID: string;
  keys: ChannelKeys;
  counter: number;
  release: () => void;
  usable: () => boolean;
}

export type Rejection = "counter_too_old" | "unknown_channel" | "bad_frame";

export type TunnelOutcome = Response | ChannelFailure | { rejected: Rejection } | { unsent: true };

const responseLost: ChannelFailure = { failure: "responseLost" };

const maxErrorBodyBytes = 1024;

/*
 * Maps an answer that is not an open response to section 8.2 by its exact
 * (status, {"error": code}) tuple of section 10. Any other answer, a gateway
 * page among them, is responseLost.
 */
function rejectionOutcome(response: Response, text: string, arrivedAt: number): TunnelOutcome {
  const code = tunnelErrors.find((known) => known === errorCode(text));
  if (code === undefined || channelErrorStatuses[code] !== response.status) {
    return responseLost;
  }
  if (code === "busy") {
    return withRetryAt("busy", retryAtFrom(response.headers.get("retry-after"), arrivedAt));
  }
  if (code === "too_large") {
    return { failure: "tooLarge" };
  }
  if (code === "counter_too_old" || code === "unknown_channel" || code === "bad_frame") {
    return { rejected: code };
  }
  return responseLost;
}

/*
 * Seals one request under the lease's counter and posts it to the tunnel,
 * calling onSent just before the post, once the lease is still usable.
 * The lease is released once the response has ended, which for an event
 * stream is after the caller's body ends. The stop signal (caller or close)
 * aborts the outer request and rejects with its reason.
 */
export async function sendTunnel(settings: ServiceSettings, lease: TunnelLease, payload: Bytes, stop: AbortSignal, onSent?: () => void): Promise<TunnelOutcome> {
  const outer = new AbortController();
  const signal = AbortSignal.any([outer.signal, stop]);
  let response: Response;
  try {
    const frame = await sealRequest(lease.keys.clientToEnclave, lease.counter, payload);
    if (!lease.usable()) {
      lease.release();
      return { unsent: true };
    }
    onSent?.();
    response = await abortable(settings.fetch(`${settings.origin}${tunnelPathPrefix}${lease.channelID}`, outerRequest("application/octet-stream", frame, signal)), signal);
  } catch {
    lease.release();
    stop.throwIfAborted();
    return responseLost;
  }
  const arrivedAt = settings.now();
  if (response.status === 200 && response.body && mediaType(response.headers.get("content-type")) === "text/event-stream") {
    return readFrames({ body: response.body, key: lease.keys.enclaveToClient, counter: lease.counter, stop, abortOuter: () => outer.abort(), release: lease.release });
  }
  try {
    if (response.status === 200) {
      return { failure: "streamBroken" };
    }
    return rejectionOutcome(response, await boundedText(response.body, maxErrorBodyBytes, signal), arrivedAt);
  } catch {
    stop.throwIfAborted();
    return responseLost;
  } finally {
    outer.abort();
    void response.body?.cancel().catch(() => undefined);
    lease.release();
  }
}
