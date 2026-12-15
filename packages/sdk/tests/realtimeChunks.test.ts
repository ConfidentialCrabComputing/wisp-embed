import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChunkUploader } from "../src/realtimeChunks.js";
import type { ChunkAnswer, UploadFailure } from "../src/realtimeChunks.js";

interface Sent {
  index: number;
  signal: AbortSignal;
  answer: (value: ChunkAnswer) => void;
}

function sender(): { sent: Sent[]; send: (index: number, bytes: Uint8Array, signal: AbortSignal) => Promise<ChunkAnswer> } {
  const sent: Sent[] = [];
  return {
    sent,
    send: (index, _bytes, signal) => new Promise((resolve) => sent.push({ index, signal, answer: resolve })),
  };
}

const chunk = new Uint8Array(4);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the chunk uploader of a realtime dictation", () => {
  it("keeps the chunks until start, then sends them in index order", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    uploader.push(chunk, Date.now());
    uploader.push(chunk, Date.now());
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    expect(sent.map((request) => request.index)).toEqual([0, 1, 2]);
    for (const request of sent) {
      request.answer("acknowledged");
    }
    await expect(uploader.drained()).resolves.toBe(2);
    expect(failures).toEqual([]);
    uploader.close();
  });

  it("keeps at most 16 requests in flight and never goes 32 indexes past the oldest chunk not acknowledged", async () => {
    const uploader = createChunkUploader({ onFailed: () => undefined });
    for (let index = 0; index < 40; index += 1) {
      uploader.push(chunk, Date.now());
    }
    const { sent, send } = sender();
    uploader.start(send);
    expect(sent.map((request) => request.index)).toEqual(Array.from({ length: 16 }, (_, index) => index));
    for (const request of sent.slice(1, 16)) {
      request.answer("acknowledged");
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(Math.max(...sent.map((request) => request.index))).toBe(30);
    for (const request of sent.slice(16)) {
      request.answer("acknowledged");
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(Math.max(...sent.map((request) => request.index))).toBe(32);
    sent[0]?.answer("acknowledged");
    await vi.advanceTimersByTimeAsync(0);
    expect(Math.max(...sent.map((request) => request.index))).toBe(39);
    uploader.close();
  });

  it("sends a chunk again 2 seconds after a send with no acknowledgement, and aborts the first request", async () => {
    const uploader = createChunkUploader({ onFailed: () => undefined });
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(1_900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.map((request) => request.index)).toEqual([0, 0]);
    expect(sent[0]?.signal.aborted).toBe(true);
    sent[1]?.answer("acknowledged");
    await expect(uploader.drained()).resolves.toBe(0);
    uploader.close();
  });

  it("sends a chunk again after a lost answer only 2 seconds after its last send", async () => {
    const uploader = createChunkUploader({ onFailed: () => undefined });
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    sent[0]?.answer("retry");
    await vi.advanceTimersByTimeAsync(1_800);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(sent).toHaveLength(2);
    uploader.close();
  });

  it("fails when a sent chunk has no acknowledgement 10 seconds after its first send", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(failures).toEqual(["audioWaited"]);
  });

  it("fails when a chunk waits unsent 10 seconds after its capture", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(10_200);
    expect(failures).toEqual(["audioWaited"]);
  });

  it("fails once on a refused chunk and sends nothing more", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    uploader.push(chunk, Date.now());
    sent[0]?.answer("failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(failures).toEqual(["chunkRefused"]);
    expect(sent[1]?.signal.aborted).toBe(true);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent).toHaveLength(2);
    expect(failures).toEqual(["chunkRefused"]);
  });
});
