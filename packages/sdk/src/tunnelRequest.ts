import { concatBytes } from "@wisp-embed/protocol/channelBytes";
import type { Bytes } from "@wisp-embed/protocol/channelBytes";
import { channelErrorStatuses, idleMaxMs, tunnelErrors, tunnelPathPrefix } from "@wisp-embed/protocol/channelConstants";
import { sealRequest } from "@wisp-embed/protocol/channelFrames";
import type { ChannelKeys } from "@wisp-embed/protocol/channelKeys";
import { retryAtFrom } from "@wisp-embed/protocol/channelRetryAfter";
import { withRetryAt } from "./channelFailure.js";
import type { ChannelFailure } from "./channelFailure.js";
import { abortable, errorCode, mediaType, outerRequest } from "./channelService.js";
import type { ServiceSettings } from "./channelService.js";
import { readFrames } from "./tunnelStream.js";

export interface TunnelLease {
  channelID: string;
  keys: ChannelKeys;
  counter: number;
  release: () => void;
}

export type Rejection = "counter_too_old" | "unknown_channel" | "bad_frame";

export type TunnelOutcome = Response | ChannelFailure | { rejected: Rejection };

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
 * Reads the body of an answer that is not an open response, which is at
 * most a small channel error: one over the limit, or one on which no byte
 * arrived for IDLE_MAX (empty chunks are not bytes), throws.
 */
async function errorBodyText(body: ReadableStream<Uint8Array> | null, signal: AbortSignal): Promise<string> {
  if (!body) {
    return "";
  }
  const reader = body.getReader();
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), idleMaxMs);
  const stop = AbortSignal.any([signal, idle.signal]);
  const parts: Bytes[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await abortable(reader.read(), stop);
      if (chunk.done) {
        return new TextDecoder().decode(concatBytes(...parts));
      }
      if (chunk.value.length === 0) {
        continue;
      }
      size += chunk.value.length;
      if (size > maxErrorBodyBytes) {
        throw new RangeError("The error body is too long");
      }
      parts.push(new Uint8Array(chunk.value));
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(), idleMaxMs);
    }
  } finally {
    clearTimeout(timer);
    void reader.cancel().catch(() => undefined);
  }
}

/*
 * Seals one request under the lease's counter and posts it to the tunnel.
 * The lease is released once the response has ended, which for an event
 * stream is after the caller's body ends. The stop signal (caller or close)
 * aborts the outer request and rejects with its reason.
 */
export async function sendTunnel(settings: ServiceSettings, lease: TunnelLease, payload: Bytes, stop: AbortSignal): Promise<TunnelOutcome> {
  const outer = new AbortController();
  const signal = AbortSignal.any([outer.signal, stop]);
  let response: Response;
  try {
    const frame = await sealRequest(lease.keys.clientToEnclave, lease.counter, payload);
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
    return rejectionOutcome(response, await errorBodyText(response.body, signal), arrivedAt);
  } catch {
    stop.throwIfAborted();
    return responseLost;
  } finally {
    outer.abort();
    void response.body?.cancel().catch(() => undefined);
    lease.release();
  }
}
