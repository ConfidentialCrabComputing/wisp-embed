export const maxInFlight = 16;
export const maxIndexesAhead = 32;
export const resendAfterMs = 2_000;
export const maxWaitMs = 10_000;
const tickMs = 100;

export type ChunkAnswer = "acknowledged" | "retry" | "failed";

export type SendChunk = (index: number, bytes: Uint8Array, signal: AbortSignal) => Promise<ChunkAnswer>;

export type UploadFailure = "chunkRefused" | "audioWaited";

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
  request?: AbortController;
}

/*
 * Sends the numbered audio chunks of one realtime dictation (ADR 0005,
 * Path). Chunks are kept from capture, each with the time its audio ended;
 * once start() gives the sender, every
 * chunk not acknowledged goes out in index order, with at most 16 requests
 * in flight and never more than 32 indexes past the oldest chunk not yet
 * acknowledged. A chunk with no acknowledgement 2 seconds after it was sent
 * goes again. The upload fails when a chunk is refused, when a chunk waits
 * unsent 10 seconds after its capture, or when a sent chunk has no
 * acknowledgement 10 seconds after its first send. drained() resolves with
 * the last index once every chunk pushed is acknowledged.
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

  const sendOne = (index: number, chunk: Chunk, sender: SendChunk) => {
    const request = new AbortController();
    const at = now();
    chunk.request?.abort();
    chunk.request = request;
    chunk.firstSentAt ??= at;
    chunk.lastSentAt = at;
    inFlight += 1;
    void sender(index, chunk.bytes, request.signal).then((answer) => {
      if (chunk.request !== request) {
        return;
      }
      chunk.request = undefined;
      inFlight -= 1;
      if (closed) {
        return;
      }
      if (answer === "failed") {
        fail("chunkRefused");
        return;
      }
      if (answer === "acknowledged") {
        waiting.delete(index);
        settleDrained();
      }
      pump();
    });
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
      if (chunk.request && chunk.lastSentAt !== undefined && at - chunk.lastSentAt >= resendAfterMs) {
        chunk.request.abort();
        chunk.request = undefined;
        inFlight -= 1;
      }
      const due = chunk.lastSentAt === undefined || at - chunk.lastSentAt >= resendAfterMs;
      if (!chunk.request && due && inFlight < maxInFlight) {
        sendOne(index, chunk, send);
      }
    }
  };

  const close = () => {
    closed = true;
    clearInterval(timer);
    for (const chunk of waiting.values()) {
      chunk.request?.abort();
    }
    waiting.clear();
    drainedListeners = [];
  };

  return {
    push: (bytes, capturedAt) => {
      if (closed) {
        return;
      }
      waiting.set(nextIndex, { bytes, capturedAt });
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
