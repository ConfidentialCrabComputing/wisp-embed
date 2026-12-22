import { maxTunnelBody } from "@usewisp/embed-protocol/channelConstants";
import { frameCounter, openRequest } from "@usewisp/embed-protocol/channelFrames";
import { declaredTooLarge, readBounded } from "./boundedBody.js";
import type { BoundedBody } from "./boundedBody.js";
import { answer } from "./channelResponses.js";
import type { Refusal } from "./channelResponses.js";
import type { ChannelTable } from "./channels.js";
import { sealedStream } from "./framePump.js";
import type { PumpTiming } from "./framePump.js";
import { innerRequest } from "./innerRequest.js";
import type { WindowDecision } from "./replayWindow.js";

export interface ChannelBinding {
  channelID: string;
}

export interface InnerApp {
  fetch: (request: Request, binding: ChannelBinding) => Response | Promise<Response>;
}

export interface TunnelOptions {
  table: ChannelTable;
  innerApp: InnerApp;
  onInnerRequest?: (request: Request) => void;
  maxOpenResponses: number;
  maxPendingUploads: number;
  maxSmallPendingUploads: number;
  uploadIdleMs: number;
  timing: PumpTiming;
}

export const smallUploadBytes = 64 * 1024;

export type Tunnel = (outer: Request, channelID: string, onEnd: () => void) => Promise<Response | Refusal>;

function windowRefusal(decision: WindowDecision): Refusal | undefined {
  if (decision === "tooOld") {
    return { code: "counter_too_old" };
  }
  if (decision === "replayed") {
    return { code: "counter_replayed" };
  }
  return undefined;
}

function declaredSmall(contentLength: string | null): boolean {
  if (contentLength === null || !/^\d+$/.test(contentLength)) {
    return false;
  }
  return Number(contentLength) <= smallUploadBytes;
}

/*
 * Section 8.1 on one frame: at most maxPendingUploads bodies are read at
 * once, and apart from them at most maxSmallPendingUploads bodies that
 * declare at most 64 KiB, such as realtime dictation chunks, read no further
 * than that, so small frames never make large ones wait; each is given up
 * after uploadIdleMs without a chunk. Every refusal but
 * counter_replayed is decided before the counter is recorded, the
 * open-response slot is taken before it too, and the second window check,
 * the record and the hold on the channel run in one synchronous step, so of
 * two copies of a frame only one reaches the router. The outer 200 leaves
 * at once; the router's answer follows in sealed frames, and the slot and
 * the hold end with the stream. The router learns the channel the frame
 * came on, to which a Browser Key proof is bound.
 */
export function createTunnel(options: TunnelOptions): Tunnel {
  let openResponses = 0;
  const pending = { small: 0, large: 0 };
  return async (outer, channelID, onEnd) => {
    const channel = options.table.find(channelID);
    if (!channel) {
      return { code: "unknown_channel" };
    }
    if (declaredTooLarge(outer.headers.get("content-length") ?? undefined, maxTunnelBody)) {
      return { code: "too_large" };
    }
    let size: "small" | "large" = "large";
    let limit = options.maxPendingUploads;
    let maxBytes = maxTunnelBody;
    if (declaredSmall(outer.headers.get("content-length"))) {
      size = "small";
      limit = options.maxSmallPendingUploads;
      maxBytes = smallUploadBytes;
    }
    if (pending[size] >= limit) {
      return { code: "busy", retryAfter: "1" };
    }
    pending[size] += 1;
    let frame: BoundedBody;
    try {
      frame = await readBounded(outer.body, maxBytes, options.uploadIdleMs);
    } finally {
      pending[size] -= 1;
    }
    if (frame === "tooLarge") {
      return { code: "too_large" };
    }
    if (frame === "unreadable") {
      return { code: "bad_frame" };
    }
    const counter = frameCounter(frame);
    if (counter === undefined) {
      return { code: "bad_frame" };
    }
    const early = windowRefusal(channel.window.check(counter));
    if (early) {
      return early;
    }
    const opened = await openRequest(channel.keys.clientToEnclave, frame);
    const request = opened && innerRequest(opened.head, opened.body, outer.headers.get("origin") ?? undefined);
    if (!request) {
      return { code: "bad_frame" };
    }
    if (openResponses >= options.maxOpenResponses) {
      return { code: "busy", retryAfter: "1" };
    }
    if (options.table.find(channelID) !== channel) {
      return { code: "unknown_channel" };
    }
    const late = windowRefusal(channel.window.checkAndRecord(counter));
    if (late) {
      return late;
    }
    options.onInnerRequest?.(request);
    openResponses += 1;
    const release = options.table.hold(channel);
    const response = Promise.resolve(request).then((inner) => options.innerApp.fetch(inner, { channelID }));
    const body = sealedStream({
      key: channel.keys.enclaveToClient,
      counter,
      response,
      bodyless: request.method === "HEAD",
      timing: options.timing,
      onEnd: () => {
        openResponses -= 1;
        release();
        onEnd();
      },
    });
    return answer(body, 200, "text/event-stream");
  };
}
