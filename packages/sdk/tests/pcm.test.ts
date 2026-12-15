import { chunkBytes } from "@usewisp/embed-protocol/realtimeDictation";
import { describe, expect, it } from "vitest";
import { createChunker, createResampler, downmix } from "../src/pcm.js";

function samplesOf(chunk: Uint8Array): number[] {
  const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  return Array.from({ length: chunk.byteLength / 2 }, (_, index) => view.getInt16(index * 2, true));
}

describe("PCM for realtime dictation", () => {
  it("averages the channels into one, and keeps a single channel as it is", () => {
    const left = Float32Array.from([1, 0, -1]);
    expect([...downmix([left, Float32Array.from([0, 0.5, -1])])]).toEqual([0.5, 0.25, -1]);
    expect(downmix([left])).toBe(left);
    expect(downmix([]).length).toBe(0);
  });

  it("resamples 48 kHz to 16 kHz by the mean of each three samples, whatever the block sizes", () => {
    const input = Float32Array.from({ length: 4_800 }, (_, index) => Math.sin(index / 10));
    const whole = createResampler(48_000)(input);
    const blocks = createResampler(48_000);
    const parts = [input.slice(0, 7), input.slice(7, 1_000), input.slice(1_000)].flatMap((part) => [...blocks(part)]);
    expect(whole.length).toBe(1_600);
    expect(parts).toEqual([...whole]);
    expect(whole[0]).toBeCloseTo(((input[0] ?? 0) + (input[1] ?? 0) + (input[2] ?? 0)) / 3, 6);
  });

  it("resamples 44.1 kHz to 16 kHz with the right count of samples", () => {
    const resample = createResampler(44_100);
    let count = 0;
    for (let block = 0; block < 441; block += 1) {
      count += resample(new Float32Array(100).fill(0.5)).length;
    }
    expect(count).toBe(16_000);
  });

  it("cuts 200 ms chunks of signed 16-bit little-endian samples, clamped to full scale", () => {
    const chunker = createChunker();
    const samples = new Float32Array(chunkBytes / 2 + 10).fill(0.25);
    samples[0] = 2;
    samples[1] = -2;
    samples[2] = -0.5;
    const chunks = chunker.push(samples);
    expect(chunks.map((chunk) => chunk.byteLength)).toEqual([chunkBytes]);
    expect(samplesOf(chunks[0] ?? new Uint8Array(0)).slice(0, 4)).toEqual([0x7fff, -0x8000, -0x4000, Math.round(0.25 * 0x7fff)]);
    const last = chunker.finish();
    expect(last?.byteLength).toBe(chunkBytes);
    expect(samplesOf(last ?? new Uint8Array(0)).slice(9, 11)).toEqual([Math.round(0.25 * 0x7fff), 0]);
    expect(chunker.finish()).toBeUndefined();
  });

  it("gives no padded chunk when the samples end on a chunk boundary", () => {
    const chunker = createChunker();
    expect(chunker.push(new Float32Array(chunkBytes))).toHaveLength(2);
    expect(chunker.finish()).toBeUndefined();
  });
});
