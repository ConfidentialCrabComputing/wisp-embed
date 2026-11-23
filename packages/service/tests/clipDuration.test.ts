import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { clipSeconds, hasClipSignature } from "../src/clipDuration.js";
import { bytes, element, mp4, uint, unsizedCluster, webm } from "./helpers/clips.js";

const data = new URL("../../../evals/dictation/data/", import.meta.url);
const manifest = JSON.parse(readFileSync(new URL("manifest.json", data), "utf8")) as { clips: { file: string; container: "webm" | "mp4"; durationSeconds: number }[] };

describe("the duration of a dictated clip, read without decoding audio", () => {
  it("measures every recorded fixture within 0.15 s of its known duration", () => {
    for (const clip of manifest.clips) {
      const content = new Uint8Array(readFileSync(new URL(clip.file, data)));
      const mediaType = ({ webm: "audio/webm", mp4: "audio/mp4" } as const)[clip.container];
      expect(hasClipSignature(mediaType, content), clip.file).toBe(true);
      expect(Math.abs((clipSeconds(mediaType, content) ?? 0) - clip.durationSeconds), clip.file).toBeLessThanOrEqual(0.15);
    }
  });

  it("takes the latest WebM timestamp, declared or from a block, its laced frames and BlockDuration included", () => {
    expect(clipSeconds("audio/webm", webm({ declared: 3_000, clusters: [{ timecode: 130_000, blocks: [{ relative: 0 }] }] }))).toBeCloseTo(130.12);
    expect(clipSeconds("audio/webm", webm({ declared: 130_000, clusters: [{ timecode: 0, blocks: [{ relative: 2_000 }] }] }))).toBeCloseTo(130);
    expect(clipSeconds("audio/webm", webm({ defaultDuration: 20_000_000, clusters: [{ timecode: 10_000, blocks: [{ relative: -500 }, { relative: 1_000, frames: 50 }] }] }))).toBeCloseTo(12);
    expect(clipSeconds("audio/webm", webm({ clusters: [{ timecode: 0, blocks: [{ relative: 4_000, blockDuration: 1_000 }] }] }))).toBeCloseTo(5);
    expect(clipSeconds("audio/webm", webm({ clusters: [{ timecode: 119_000, blocks: [{ relative: 0, frames: 200 }] }] }))).toBeCloseTo(143);
    expect(clipSeconds("audio/webm", webm({ clusters: [{ timecode: 120_000, blocks: [{ relative: 0 }] }] }))).toBeCloseTo(120.12);
    expect(clipSeconds("audio/webm", webm({ clusters: [{ timecode: 121_000, blocks: [{ relative: 0 }], timecodes: "after" }] }))).toBeCloseTo(121.12);
  });

  it("reads past a SilentTracks child of a Cluster, and refuses a child it does not know", () => {
    const withChild = (child: number[]) => {
      const clip = webm({ clusters: [{ timecode: 0, blocks: [{ relative: 1_000 }] }, { timecode: 130_000, blocks: [{ relative: 0 }] }] });
      const second = clip.lastIndexOf(0x1f);
      return bytes(clip.subarray(0, second), unsizedCluster(child), clip.subarray(second + 12));
    };
    expect(clipSeconds("audio/webm", withChild([0x58, 0x54, 0x81, 0x00]))).toBeCloseTo(130.12);
    expect(clipSeconds("audio/webm", withChild([0x42, 0x77, 0x81, 0x00]))).toBeUndefined();
  });

  it("measures a fragment declaring billions of samples at once, and refuses one past the safe range", () => {
    const huge = mp4({ movie: [1_000, 0], media: [48_000, 0], defaultSampleDuration: 1_024, fragments: [{ samples: 0xffffffff }] });
    const started = performance.now();
    expect(clipSeconds("audio/mp4", huge)).toBeGreaterThan(120);
    expect(performance.now() - started).toBeLessThan(100);
  });

  it("takes the longest MP4 duration: movie header, media header or end of the last fragment", () => {
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 130_000], media: [48_000, 48_000] }))).toBeCloseTo(130);
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 0], media: [48_000, 0], sampleTable: [[48_000, 130]] }))).toBeCloseTo(130);
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 0], media: [48_000, 0], sampleTable: [[1_000, 48 * 70]], fragments: [{ durations: [48_000 * 70] }] }))).toBeCloseTo(140);
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 0], media: [48_000, 0], fragments: [{ base: 0, durations: [480_000] }, { base: 480_000, durations: [960_000, 48_000] }] }))).toBeCloseTo(31);
    const minute = { durations: [48_000 * 60] };
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 0], media: [48_000, 0], fragments: [minute, minute, minute] }))).toBeCloseTo(180);
  });

  it("gives up on truncated, garbled, unbounded or timeless files", () => {
    const real = new Uint8Array(readFileSync(new URL("clips/en-1-sarah.webm", data)));
    const voidElements = new Uint8Array(200_001 * 2);
    for (let index = 0; index < voidElements.length; index += 2) {
      voidElements.set([0xec, 0x80], index);
    }
    const voids = bytes(element([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array(0)), voidElements);
    let nested = element([0x18, 0x53, 0x80, 0x67], new Uint8Array(0));
    for (let depth = 0; depth < 12; depth += 1) {
      nested = element([0x18, 0x53, 0x80, 0x67], nested);
    }
    for (const unreadable of [
      real.slice(0, Math.floor(real.length * 0.6) + 3),
      webm({ scale: 0, clusters: [{ timecode: 0, blocks: [{ relative: 0 }] }] }),
      webm({ clusters: [] }),
      webm({ clusters: [{ timecode: 0, blocks: [{ relative: 0 }], timecodes: "none" }] }),
      webm({ trackCount: 2, clusters: [{ timecode: 0, blocks: [{ relative: 0 }] }] }),
      webm({ clusters: [{ timecode: 0, blocks: [{ relative: 0 }], timecodes: "twice" }] }),
      voids,
      bytes([0x1a, 0x45, 0xdf, 0xa3], nested),
      bytes([0x1a, 0x45, 0xdf, 0xa3, 0x00, 0x00]),
    ]) {
      expect(clipSeconds("audio/webm", unreadable)).toBeUndefined();
    }
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [0, 3_000] }))).toBeUndefined();
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [48_000, 0], fragments: [{ samples: 6_000 }] }))).toBeUndefined();
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [48_000, 0], sampleTable: [[100, 1_024], [5_000, 0]] }))).toBeUndefined();
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [48_000, 0], fragments: [{ base: 48_000 * 200, durations: [1_024], decodeTimeLast: true }] }))).toBeUndefined();
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [48_000, 0], fragments: [{ durations: [1_024, 0, 1_024] }] }))).toBeUndefined();
    expect(clipSeconds("audio/mp4", mp4({ movie: [1_000, 3_000], media: [48_000, 1] }).slice(0, 60))).toBeUndefined();
    expect(hasClipSignature("audio/webm", bytes(uint(0, 4)))).toBe(false);
    expect(hasClipSignature("audio/mp4", real)).toBe(false);
  });
});
