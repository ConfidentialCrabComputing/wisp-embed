import { concatBytes } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { idleMaxMs, maxDataLineCharacters, nullBodyStatuses } from "@usewisp/embed-protocol/channelConstants";
import { openResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import { StreamBroken } from "./channelFailure.js";
import type { ChannelFailure } from "./channelFailure.js";
import { exactKeys, mediaType } from "./channelService.js";

export interface FrameSource {
  body: ReadableStream<Uint8Array>;
  key: CryptoKey;
  counter: number;
  stop: AbortSignal;
  abortOuter: () => void;
  release: () => void;
}

interface InnerHead {
  status: number;
  headers: Headers;
}

type Step = "more" | "fin" | "broken";

const dataPrefix = "data: ";
const maxLineCharacters = dataPrefix.length + maxDataLineCharacters;

function innerHead(value: unknown): InnerHead | undefined {
  if (!exactKeys(value, ["status", "headers"]) || typeof value.status !== "number" || !Number.isInteger(value.status) || value.status < 200 || value.status > 599) {
    return undefined;
  }
  const fields = value.headers;
  if (typeof fields !== "object" || fields === null || Array.isArray(fields) || !Object.values(fields).every((field) => typeof field === "string")) {
    return undefined;
  }
  try {
    return { status: value.status, headers: new Headers(fields as Record<string, string>) };
  } catch {
    return undefined;
  }
}

function isEventStream(head: InnerHead): boolean {
  return mediaType(head.headers.get("content-type")) === "text/event-stream" && !nullBodyStatuses.includes(head.status);
}

function lineSplitter(): (text: string) => string[] | undefined {
  let pending = "";
  return (text) => {
    const lines: string[] = [];
    let start = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
      lines.push(pending + text.slice(start, end));
      pending = "";
      start = end + 1;
    }
    pending += text.slice(start);
    if (pending.length > maxLineCharacters || lines.some((line) => line.length > maxLineCharacters)) {
      return undefined;
    }
    return lines;
  };
}

interface QueuedBody {
  body: ReadableStream<Uint8Array>;
  push: (bytes: Bytes) => Promise<void>;
  end: (reason?: unknown) => void;
}

/*
 * A streamed inner body fed by opened frames and read on demand. A push
 * settles once the reader took everything queued (or cancelled), so frames
 * are opened no faster than they are read. An end with a reason errors the
 * body only once the bytes already queued were read, so what arrived before
 * a break stays readable.
 */
function queuedBody(onCancel: () => void): QueuedBody {
  const queued: Bytes[] = [];
  let ended: { reason?: unknown } | undefined;
  let wake: () => void = () => undefined;
  let drained: () => void = () => undefined;
  const body = new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        while (queued.length === 0 && !ended) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const next = queued.shift();
        if (queued.length === 0) {
          drained();
        }
        if (next) {
          controller.enqueue(next);
          return;
        }
        if (ended?.reason !== undefined) {
          controller.error(ended.reason);
          return;
        }
        controller.close();
      },
      cancel: () => {
        drained();
        onCancel();
      },
    },
    { highWaterMark: 0 },
  );
  return {
    body,
    push: (bytes) => {
      queued.push(bytes);
      wake();
      return new Promise<void>((resolve) => {
        drained = resolve;
      });
    },
    end: (reason) => {
      ended = { reason };
      wake();
    },
  };
}

/*
 * Reads the sealed frames of one tunnel response (section 7), opening frame
 * n with seq n. An inner event stream is handed over as soon as frame 0
 * opens and fed as its reader asks, IDLE_MAX paused while it does not; a
 * break errors it with StreamBroken and keeps what was delivered. Any other
 * inner response is handed over only after its FIN frame. Lines other than
 * one data line per event, comments and the empty line, a line over the
 * limit (unfinished lines included), a frame that does not open, an end
 * before FIN and IDLE_MAX without a byte are all streamBroken. The stop
 * signal (caller or close) ends it with its reason.
 */
export function readFrames(source: FrameSource): Promise<Response | ChannelFailure> {
  let deliver: (answer: Response | ChannelFailure) => void = () => undefined;
  let refuse: (reason: unknown) => void = () => undefined;
  const delivered = new Promise<Response | ChannelFailure>((resolve, reject) => {
    deliver = resolve;
    refuse = reject;
  });
  const reader = source.body.getReader();
  const decoder = new TextDecoder();
  const split = lineSplitter();
  const parts: Bytes[] = [];
  let head: InnerHead | undefined;
  let inner: QueuedBody | undefined;
  let innerCancelled = false;
  let eventValue: string | undefined;
  let seq = 0;
  let halted: () => void = () => undefined;
  const whenHalted = new Promise<void>((resolve) => {
    halted = resolve;
  });
  const halt = () => {
    halted();
    source.abortOuter();
    void reader.cancel().catch(() => undefined);
  };
  let idle = setTimeout(halt, idleMaxMs);
  source.stop.addEventListener("abort", halt, { once: true });
  if (source.stop.aborted) {
    halt();
  }

  const begin = (value: unknown): boolean => {
    head = innerHead(value);
    if (head && isEventStream(head)) {
      inner = queuedBody(() => {
        innerCancelled = true;
        halt();
      });
      deliver(new Response(inner.body, head));
    }
    return head !== undefined;
  };

  const openFrame = async (value: string): Promise<Step> => {
    const frame = await openResponseFrame(source.key, source.counter, seq, value);
    if (!frame || (seq === 0 && !begin(frame.head))) {
      return "broken";
    }
    seq += 1;
    if (!inner) {
      parts.push(frame.body);
    } else if (frame.body.length > 0 && !innerCancelled) {
      clearTimeout(idle);
      await Promise.race([inner.push(frame.body), whenHalted]);
      idle = setTimeout(halt, idleMaxMs);
    }
    if (frame.fin) {
      return "fin";
    }
    return "more";
  };

  const onLine = async (line: string): Promise<Step> => {
    if (line.startsWith(":")) {
      return "more";
    }
    if (line === "") {
      const value = eventValue;
      eventValue = undefined;
      if (value === undefined) {
        return "more";
      }
      return openFrame(value);
    }
    if (!line.startsWith(dataPrefix) || eventValue !== undefined) {
      return "broken";
    }
    eventValue = line.slice(dataPrefix.length);
    return "more";
  };

  const pump = async (): Promise<Step> => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) {
        return "broken";
      }
      if (chunk.value.length > 0) {
        clearTimeout(idle);
        idle = setTimeout(halt, idleMaxMs);
      }
      const lines = split(decoder.decode(chunk.value, { stream: true }));
      if (!lines) {
        return "broken";
      }
      for (const line of lines) {
        const step = await onLine(line);
        if (step !== "more") {
          return step;
        }
      }
    }
  };

  const finish = (step: Step) => {
    if (step === "fin" && head) {
      if (!inner) {
        let body: Bytes | null = concatBytes(...parts);
        if (nullBodyStatuses.includes(head.status)) {
          body = null;
        }
        deliver(new Response(body, head));
      } else if (!innerCancelled) {
        inner.end();
      }
      return;
    }
    let reason: unknown = new StreamBroken();
    if (source.stop.aborted) {
      reason = source.stop.reason;
      refuse(reason);
    }
    deliver({ failure: "streamBroken" });
    inner?.end(reason);
  };

  void pump()
    .catch((): Step => "broken")
    .then(finish)
    .finally(() => {
      clearTimeout(idle);
      source.stop.removeEventListener("abort", halt);
      void reader.cancel().catch(() => undefined);
      source.release();
    });
  return delivered;
}
