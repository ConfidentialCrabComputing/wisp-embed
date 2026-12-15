export const maxInFlight = 16;
export const maxIndexesAhead = 32;
export const resendAfterMs = 2_000;
export const maxWaitMs = 10_000;
const tickMs = 100;

export type UploadFailure = "chunkRefused" | "channelFailed" | "dictationEnded" | "audioWaited";

export type ChunkAnswer = "acknowledged" | "retry" | Exclude<UploadFailure, "audioWaited">;

export type SendChunk = (index: number, bytes: Uint8Array, signal: AbortSignal, onSent: () => void) => Promise<ChunkAnswer>;

export interface ChunkUploader {
  push: (bytes: Uint8Array, capturedAt: number) => void;
  start: (send: SendChunk) => void;
  drained: () => Promise<number>;
  close: () => void;
}

interface Chunk {
  bytes: Uint8Array;
  capturedAt: number;
  firstSentAt?: number;
  lastSentAt?: number;
  requests: Set<AbortController>;
  queued?: AbortController;
}

/*
 * Sends the numbered audio chunks of one realtime dictation (ADR 0005,
 * Path). Chunks are kept from capture, each with the time its audio ended;
 * once start() gives the sender, every
 * chunk not acknowledged goes out in index order, with at most 16 requests
 * in flight and never more than 32 indexes past the oldest chunk not yet
 * acknowledged. Every request under way counts toward the 16. A request is
 * sent when it leaves on the channel, and a chunk has at most one request
 * that waits to leave. A chunk with no acknowledgement 2 seconds after it
 * was sent, or after a request that did not leave ended, goes again, and
 * its earlier requests go on: the first acknowledgement of an index counts
 * and aborts the other requests for it. When the 16 are taken and the
 * oldest chunk is due again, the request of the highest other index is
 * aborted to make room. The upload fails with the failure a chunk answer
 * gives, when a chunk waits unsent 10 seconds after its capture, or when a
 * sent chunk has no acknowledgement 10 seconds after its first send.
 * drained() resolves with the last index once every chunk pushed is
 * acknowledged.
 */
export function createChunkUploader(options: { now?: () => number; onFailed: (failure: UploadFailure) => void }): ChunkUploader {
  const now = options.now ?? (() => Date.now());
  const waiting = new Map<number, Chunk>();
  let nextIndex = 0;
  let send: SendChunk | undefined;
  let closed = false;
  let inFlight = 0;
  let drainedListeners: (() => void)[] = [];
  const timer = setInterval(() => pump(), tickMs);

  const fail = (failure: UploadFailure) => {
    if (!closed) {
      close();
      options.onFailed(failure);
    }
  };

  const settleDrained = () => {
    if (waiting.size === 0) {
      const listeners = drainedListeners;
      drainedListeners = [];
      for (const listener of listeners) {
        listener();
      }
    }
  };

  const drop = (chunk: Chunk, request: AbortController) => {
    if (chunk.queued === request) {
      chunk.queued = undefined;
    }
    if (chunk.requests.delete(request)) {
      inFlight -= 1;
    }
  };

  const abortAll = (chunk: Chunk) => {
    for (const request of chunk.requests) {
      request.abort();
      drop(chunk, request);
    }
  };

  const sendOne = (index: number, chunk: Chunk, sender: SendChunk) => {
    const request = new AbortController();
    chunk.requests.add(request);
    chunk.queued = request;
    inFlight += 1;
    const onSent = () => {
      const at = now();
      if (chunk.queued === request) {
        chunk.queued = undefined;
      }
      chunk.firstSentAt ??= at;
      chunk.lastSentAt = at;
    };
    void sender(index, chunk.bytes, request.signal, onSent).then((answer) => {
      if (chunk.queued === request) {
        chunk.lastSentAt = now();
      }
      drop(chunk, request);
      if (closed || waiting.get(index) !== chunk) {
        return;
      }
      if (answer !== "acknowledged" && answer !== "retry") {
        fail(answer);
        return;
      }
      if (answer === "acknowledged") {
        waiting.delete(index);
        abortAll(chunk);
        settleDrained();
      }
      pump();
    });
  };

  const makeRoom = (oldest: number) => {
    const holder = [...waiting].reverse().find(([index, chunk]) => index !== oldest && chunk.requests.size > 0)?.[1];
    const request = [...(holder?.requests ?? [])].at(-1);
    if (holder && request) {
      request.abort();
      drop(holder, request);
    }
  };

  const pump = () => {
    if (closed) {
      return;
    }
    const at = now();
    for (const chunk of waiting.values()) {
      if (at - (chunk.firstSentAt ?? chunk.capturedAt) > maxWaitMs) {
        fail("audioWaited");
        return;
      }
    }
    if (!send) {
      return;
    }
    const [oldest] = waiting.keys();
    for (const [index, chunk] of waiting) {
      if (oldest === undefined || index > oldest + maxIndexesAhead) {
        return;
      }
      const due = !chunk.queued && (chunk.lastSentAt === undefined || at - chunk.lastSentAt >= resendAfterMs);
      if (due && inFlight >= maxInFlight && index === oldest) {
        makeRoom(oldest);
      }
      if (due && inFlight < maxInFlight) {
        sendOne(index, chunk, send);
      }
    }
  };

  const close = () => {
    closed = true;
    clearInterval(timer);
    for (const chunk of waiting.values()) {
      abortAll(chunk);
    }
    waiting.clear();
    drainedListeners = [];
  };

  return {
    push: (bytes, capturedAt) => {
      if (closed) {
        return;
      }
      waiting.set(nextIndex, { bytes, capturedAt, requests: new Set() });
      nextIndex += 1;
      pump();
    },
    start: (sender) => {
      send = sender;
      pump();
    },
    drained: () =>
      new Promise((resolve) => {
        drainedListeners.push(() => resolve(nextIndex - 1));
        settleDrained();
      }),
    close,
  };
}
