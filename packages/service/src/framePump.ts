import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { maxEventPlaintext, nullBodyStatuses } from "@usewisp/embed-protocol/channelConstants";
import { encodeResponsePayload, responsePayloadOverhead, sealResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import type { ResponseHead } from "@usewisp/embed-protocol/channelFrames";

export interface PumpTiming {
  coalesceMs: number;
  keepaliveMs: number;
}

export interface SealedResponse {
  key: CryptoKey;
  counter: number;
  response: Promise<Response>;
  bodyless: boolean;
  timing: PumpTiming;
  onEnd: () => void;
}

type InnerEvent = { kind: "response"; response: Response } | { kind: "read"; result: ReadableStreamReadResult<Uint8Array> };

const encoder = new TextEncoder();
const comment = encoder.encode(":\n\n");

function responseHead(response: Response): ResponseHead {
  const headers: Record<string, string> = {};
  for (const [name, value] of response.headers) {
    headers[name] = value;
  }
  return { status: response.status, headers };
}

function within<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T | "timeout" | "stopped"> {
  let cleanup = () => undefined;
  const limit = new Promise<"timeout" | "stopped">((resolve) => {
    const onAbort = () => resolve("stopped");
    const timer = setTimeout(() => resolve("timeout"), Math.max(0, ms));
    signal.addEventListener("abort", onAbort);
    cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
  });
  return Promise.race([promise, limit]).finally(cleanup);
}

/*
 * Seals the router's Response into SSE frames, one output per pull so the
 * router's body is read no faster than the client takes the frames. Frame 0
 * carries the head; body bytes wait up to COALESCE after the first of them,
 * a frame is sealed at once when it is full or the body ends (with FIN), and
 * a comment goes out when KEEPALIVE passed since the last write. A failure
 * closes the stream without FIN; closing or cancelling it cancels the body.
 */
export function sealedStream(options: SealedResponse): ReadableStream<Uint8Array> {
  const { key, counter, timing } = options;
  const stop = new AbortController();
  void options.response.catch(() => undefined);
  let readMore = (): Promise<InnerEvent> => options.response.then((response) => ({ kind: "response", response }));
  let pending: Promise<InnerEvent> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let received = false;
  let head: ResponseHead | undefined;
  const chunks: Uint8Array[] = [];
  let buffered = 0;
  let flushAt: number | undefined;
  let bodyDone = false;
  let finSent = false;
  let ended = false;
  let seq = 0;
  let lastWrite = performance.now();

  const end = () => {
    ended = true;
    stop.abort();
    if (reader) {
      void reader.cancel().catch(() => undefined);
    } else {
      void options.response.then((response) => response.body?.cancel()).catch(() => undefined);
    }
    options.onEnd();
  };
  const take = (count: number): Bytes => {
    const taken = new Uint8Array(count);
    let offset = 0;
    while (offset < count) {
      const chunk = chunks.shift() ?? new Uint8Array(0);
      const used = Math.min(chunk.length, count - offset);
      taken.set(chunk.subarray(0, used), offset);
      offset += used;
      if (used < chunk.length) {
        chunks.unshift(chunk.subarray(used));
      }
    }
    buffered -= count;
    return taken;
  };
  const frame = (fin: boolean, count: number): Bytes => {
    const payload = encodeResponsePayload(fin, head, take(count));
    head = undefined;
    finSent = fin;
    if (buffered === 0) {
      flushAt = undefined;
    }
    return payload;
  };
  const due = (): Bytes | undefined => {
    const room = maxEventPlaintext - 4 - responsePayloadOverhead(head);
    if (!received) {
      return undefined;
    }
    if (bodyDone && buffered <= room) {
      return frame(true, buffered);
    }
    if (buffered >= room) {
      return frame(false, room);
    }
    if (flushAt !== undefined && performance.now() >= flushAt) {
      return frame(false, buffered);
    }
    return undefined;
  };
  const absorb = (event: InnerEvent) => {
    pending = undefined;
    if (event.kind === "response") {
      const { response } = event;
      received = true;
      head = responseHead(response);
      if (responsePayloadOverhead(head) > maxEventPlaintext - 4) {
        throw new Error("The response head does not fit in a frame");
      }
      if (!response.body || options.bodyless || nullBodyStatuses.includes(response.status)) {
        bodyDone = true;
        return;
      }
      const bodyReader = response.body.getReader();
      reader = bodyReader;
      readMore = () => bodyReader.read().then((result) => ({ kind: "read", result }));
      return;
    }
    if (event.result.done) {
      bodyDone = true;
      return;
    }
    if (event.result.value.length === 0) {
      return;
    }
    chunks.push(event.result.value);
    buffered += event.result.value.length;
    flushAt ??= performance.now() + timing.coalesceMs;
  };
  const sealed = async (payload: Bytes): Promise<Uint8Array> => {
    const line = await sealResponseFrame(key, counter, seq, payload);
    seq += 1;
    lastWrite = performance.now();
    return encoder.encode(line);
  };
  const next = async (): Promise<Uint8Array | undefined> => {
    for (;;) {
      const payload = due();
      if (payload) {
        return sealed(payload);
      }
      if (performance.now() >= lastWrite + timing.keepaliveMs) {
        lastWrite = performance.now();
        return comment;
      }
      let deadline = lastWrite + timing.keepaliveMs;
      if (flushAt !== undefined) {
        deadline = Math.min(deadline, flushAt);
      }
      pending ??= readMore();
      const outcome = await within(pending, deadline - performance.now(), stop.signal);
      if (outcome === "stopped") {
        return undefined;
      }
      if (outcome === "timeout") {
        continue;
      }
      absorb(outcome);
      if (outcome.kind === "read" && !outcome.result.done && outcome.result.value.length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  };
  return new ReadableStream<Uint8Array>(
    {
      pull: async (controller) => {
        const output = await next().catch(() => undefined);
        if (ended) {
          return;
        }
        if (output) {
          controller.enqueue(output);
        }
        if (!output || finSent) {
          end();
          controller.close();
        }
      },
      cancel: () => {
        if (!ended) {
          end();
        }
      },
    },
    { highWaterMark: 0 },
  );
}
