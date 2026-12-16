import { chunkBytes } from "@usewisp/embed-protocol/realtimeDictation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pcmCaptureSupported, startPcmCapture } from "../../src/pcmCapture.js";
import { requestMicrophone } from "../../src/recorder.js";

function peak(chunk: Uint8Array): number {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  let highest = 0;
  for (let index = 0; index < chunk.byteLength; index += 2) {
    highest = Math.max(highest, Math.abs(view.getInt16(index, true)));
  }
  return highest;
}

describe("the PCM capture in a real browser", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("cuts the fake microphone into 200 ms chunks of 16 kHz PCM16, pads the last one and stops its tracks", async () => {
    expect(pcmCaptureSupported()).toBe(true);
    const stream = await requestMicrophone();
    const chunks: Uint8Array[] = [];
    const times: number[] = [];
    const startedAt = performance.now();
    const capture = await startPcmCapture(stream, (chunk, capturedAt) => {
      chunks.push(chunk);
      times.push(capturedAt);
    });
    const levels: number[] = [];
    for (let sample = 0; sample < 15; sample += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      levels.push(capture.level());
    }
    expect(await capture.finish()).toBe(true);
    const elapsedMs = performance.now() - startedAt;
    expect(chunks.every((chunk) => chunk.byteLength === chunkBytes)).toBe(true);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks.length).toBeLessThanOrEqual(Math.ceil(elapsedMs / 200) + 1);
    expect(Math.max(...chunks.map(peak))).toBeGreaterThan(1_000);
    expect(Math.max(...levels)).toBeGreaterThan(0);
    expect(times.slice(1).map((time, index) => time - (times[index] ?? 0))).toEqual(times.slice(1).map(() => 200));
    expect(stream.getTracks().every((track) => track.readyState === "ended")).toBe(true);
    const count = chunks.length;
    await capture.finish();
    expect(chunks).toHaveLength(count);
  });

  it("reports an incomplete capture when the AudioContext stopped running during it, even after a flush the worklet confirmed", async () => {
    const sources = vi.spyOn(AudioContext.prototype, "createMediaStreamSource");
    const stream = await requestMicrophone();
    const chunks: Uint8Array[] = [];
    const capture = await startPcmCapture(stream, (chunk) => chunks.push(chunk));
    const audio = sources.mock.results[0]?.value.context as AudioContext;
    await vi.waitUntil(() => chunks.length >= 2, { timeout: 5_000 });
    await audio.suspend();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const paused = chunks.length;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(chunks).toHaveLength(paused);
    await audio.resume();
    await vi.waitUntil(() => chunks.length > paused, { timeout: 5_000 });
    expect(await capture.finish()).toBe(false);
  });

  it("gives one chunk of silence when finished before any audio", async () => {
    const stream = await requestMicrophone();
    const chunks: Uint8Array[] = [];
    const capture = await startPcmCapture(stream, (chunk) => chunks.push(chunk));
    expect(await capture.finish()).toBe(true);
    expect(chunks).toHaveLength(1);
    expect(peak(chunks[0] ?? new Uint8Array(0))).toBe(0);
  });
});
