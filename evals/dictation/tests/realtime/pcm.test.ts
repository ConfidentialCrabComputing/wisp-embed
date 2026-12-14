import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chunkBytes, decodeArguments, decodeToPcm, pacedChunks, pcmChunks } from "../../src/realtime/pcm.js";

function fakeFfmpeg(bytes: number): string {
  const directory = mkdtempSync(path.join(tmpdir(), "fake-ffmpeg-"));
  const file = path.join(directory, "ffmpeg");
  writeFileSync(file, `#!/usr/bin/env node\nprocess.stdout.write(Buffer.alloc(${bytes}, 1));\n`);
  chmodSync(file, 0o755);
  return file;
}

describe("PCM", () => {
  it("asks ffmpeg for mono 16 kHz signed 16-bit PCM on stdout, without reading stdin", () => {
    expect(decodeArguments("clip.webm")).toEqual(["-nostdin", "-v", "error", "-i", "clip.webm", "-f", "s16le", "-acodec", "pcm_s16le", "-ac", "1", "-ar", "16000", "-"]);
  });

  it("returns what ffmpeg wrote, and refuses an empty or odd output", async () => {
    expect(await decodeToPcm("clip.webm", fakeFfmpeg(6400))).toHaveLength(6400);
    await expect(decodeToPcm("clip.webm", fakeFfmpeg(0))).rejects.toThrow("decoded 0 bytes");
    await expect(decodeToPcm("clip.webm", fakeFfmpeg(3))).rejects.toThrow("decoded 3 bytes");
  });

  it("cuts 250 ms chunks of 8000 bytes, the last one shorter", () => {
    expect(chunkBytes(250)).toBe(8000);
    expect(() => chunkBytes(0)).toThrow("whole number");
    expect(() => chunkBytes(0.01)).toThrow("whole number");
    expect(pcmChunks(Buffer.alloc(20000), 250).map((chunk) => chunk.length)).toEqual([8000, 8000, 4000]);
  });

  it("releases chunk n at n chunk durations on an absolute schedule and ends at the audio's real end", async () => {
    let now = 0;
    const waits: number[] = [];
    const clock = {
      now: () => now,
      sleep: async (milliseconds: number) => {
        waits.push(milliseconds);
        now += milliseconds + 3;
      },
    };
    const stats = { maxLagMs: 0 };
    const released: number[] = [];
    for await (const chunk of pacedChunks(pcmChunks(Buffer.alloc(20000), 250), 250, clock, stats)) {
      released.push(now);
      expect(chunk.length).toBeGreaterThan(0);
    }
    expect(released).toEqual([3, 253, 503]);
    expect(waits).toEqual([0, 247, 247, 122]);
    expect(stats.maxLagMs).toBe(3);
  });
});
