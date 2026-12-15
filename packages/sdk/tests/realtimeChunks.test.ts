import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChunkUploader } from "../src/realtimeChunks.js";
import type { ChunkAnswer, SendChunk, UploadFailure } from "../src/realtimeChunks.js";

interface Sent {
  index: number;
  signal: AbortSignal;
  answered: boolean;
  leave: () => void;
  answer: (value: ChunkAnswer) => void;
}

function sender(options: { leaves: boolean } = { leaves: true }): { sent: Sent[]; send: SendChunk } {
  const sent: Sent[] = [];
  return {
    sent,
    send: (index, _bytes, signal, onSent) =>
      new Promise((resolve) => {
        const request: Sent = {
          index,
          signal,
          answered: false,
          leave: onSent,
          answer: (value) => {
            request.answered = true;
            resolve(value);
          },
        };
        sent.push(request);
        if (options.leaves) {
          onSent();
        }
      }),
  };
}

function outstanding(sent: Sent[]): number {
  return sent.filter((request) => !request.answered && !request.signal.aborted).length;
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

  it("sends a chunk again 2 seconds after a send with no acknowledgement, takes the late acknowledgement of the first request, and ignores a duplicate", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(1_900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent.map((request) => request.index)).toEqual([0, 0]);
    expect(sent[0]?.signal.aborted).toBe(false);
    sent[0]?.answer("acknowledged");
    await expect(uploader.drained()).resolves.toBe(0);
    expect(sent[1]?.signal.aborted).toBe(true);
    sent[1]?.answer("acknowledged");
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((request) => request.index)).toEqual([0, 0, 1]);
    sent[2]?.answer("acknowledged");
    await expect(uploader.drained()).resolves.toBe(1);
    expect(failures).toEqual([]);
    uploader.close();
  });

  it("drains when every acknowledgement comes 2.3 seconds after its request, with at most 16 requests under way", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    let underWay = 0;
    let most = 0;
    uploader.start(
      (_index, _bytes, signal, onSent) =>
        new Promise((resolve) => {
          onSent();
          underWay += 1;
          most = Math.max(most, underWay);
          const timer = setTimeout(() => {
            underWay -= 1;
            resolve("acknowledged");
          }, 2_300);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            underWay -= 1;
            resolve("retry");
          });
        }),
    );
    for (let index = 0; index < 40; index += 1) {
      uploader.push(chunk, Date.now());
    }
    for (let index = 0; index < 25; index += 1) {
      await vi.advanceTimersByTimeAsync(200);
      uploader.push(chunk, Date.now());
    }
    const drained = uploader.drained();
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(drained).resolves.toBe(64);
    expect([failures, most <= 16]).toEqual([[], true]);
  });

  it("makes room for the oldest chunk when 16 stalled requests take every slot, and recovers when the answers come", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    for (let index = 0; index < 40; index += 1) {
      uploader.push(chunk, Date.now());
    }
    const { sent, send } = sender();
    uploader.start(send);
    expect(outstanding(sent)).toBe(16);
    await vi.advanceTimersByTimeAsync(2_100);
    expect(sent.slice(16).map((request) => request.index)).toEqual([0]);
    expect(sent[15]?.signal.aborted).toBe(true);
    expect(outstanding(sent)).toBe(16);
    sent[16]?.answer("acknowledged");
    for (const request of sent.slice(1, 15)) {
      request.answer("acknowledged");
    }
    await vi.advanceTimersByTimeAsync(0);
    expect([sent[0]?.signal.aborted, outstanding(sent)]).toEqual([true, 16]);
    expect(Math.max(...sent.map((request) => request.index))).toBe(30);
    while (outstanding(sent) > 0) {
      for (const request of sent.filter((each) => !each.answered && !each.signal.aborted)) {
        request.answer("acknowledged");
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(outstanding(sent)).toBeLessThanOrEqual(16);
    }
    await expect(uploader.drained()).resolves.toBe(39);
    expect(failures).toEqual([]);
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

  it("starts the resend clock when a request leaves, with one request per index waiting to leave", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { sent, send } = sender({ leaves: false });
    uploader.start(send);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(4_500);
    expect(sent.map((request) => request.index)).toEqual([0]);
    sent[0]?.leave();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(2);
    sent[0]?.answer("acknowledged");
    await expect(uploader.drained()).resolves.toBe(0);
    expect(failures).toEqual([]);
    uploader.close();
  });

  it("waits the resend window after a request that ended before it left, and fails when the chunk never leaves within 10 seconds of its capture", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { sent, send } = sender({ leaves: false });
    uploader.start(send);
    uploader.push(chunk, Date.now());
    sent[0]?.answer("retry");
    await vi.advanceTimersByTimeAsync(1_900);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(8_000);
    expect([sent.length, failures]).toEqual([2, ["audioWaited"]]);
  });

  it("fails with the failure a chunk answer gives", async () => {
    for (const failure of ["channelFailed", "dictationEnded"] as const) {
      const failures: UploadFailure[] = [];
      const uploader = createChunkUploader({ onFailed: (each) => failures.push(each) });
      const { sent, send } = sender();
      uploader.start(send);
      uploader.push(chunk, Date.now());
      sent[0]?.answer(failure);
      await vi.advanceTimersByTimeAsync(0);
      expect(failures).toEqual([failure]);
    }
  });

  it("fails once on a refused chunk and sends nothing more", async () => {
    const failures: UploadFailure[] = [];
    const uploader = createChunkUploader({ onFailed: (failure) => failures.push(failure) });
    const { sent, send } = sender();
    uploader.start(send);
    uploader.push(chunk, Date.now());
    uploader.push(chunk, Date.now());
    sent[0]?.answer("chunkRefused");
    await vi.advanceTimersByTimeAsync(0);
    expect(failures).toEqual(["chunkRefused"]);
    expect(sent[1]?.signal.aborted).toBe(true);
    uploader.push(chunk, Date.now());
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent).toHaveLength(2);
    expect(failures).toEqual(["chunkRefused"]);
  });
});
