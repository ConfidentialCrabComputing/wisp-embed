import { describe, expect, it } from "vitest";
import type { Clip } from "../../src/dataset.js";
import { alignErrors, windowRates } from "../../src/release/alignment.js";
import { buildLongFixture, chosenReference, windowBoundaries } from "../../src/release/longFixture.js";
import { burst, pacedStream, paddedChunks } from "../../src/release/pacing.js";
import { retriable, scoreLong, summarizeStream } from "../../src/release/proxyMeasures.js";
import type { ProxyStreamResult } from "../../src/release/proxyStream.js";

function clip(clipID: string, language: Clip["language"], reference: string): Clip {
  return { clipID, language, file: `clips/${clipID}.webm`, container: "webm", codec: "opus", durationSeconds: 1, reference, voice: "v", tags: [], provenance: { kind: "synthetic-tts", tool: "t", consent: "c" } };
}

function fakeClock() {
  let time = 0;
  const slept: number[] = [];
  return { slept, clock: { now: () => time, sleep: async (milliseconds: number) => { slept.push(milliseconds); time += milliseconds; } } };
}

describe("alignErrors", () => {
  it("charges substitutions, deletions and insertions to reference positions", () => {
    expect(alignErrors(["a", "b", "c", "d"], ["a", "x", "d", "e"])).toEqual({ errors: [0, 1, 1, 1], total: 3 });
    expect(alignErrors(["a", "b"], ["z", "a", "b"])).toEqual({ errors: [1, 0], total: 1 });
    expect(alignErrors([], ["a"])).toEqual({ errors: [1], total: 1 });
    expect(alignErrors(["a"], [])).toEqual({ errors: [1], total: 1 });
  });

  it("splits the counts into windows at the given boundaries", () => {
    expect(windowRates([0, 1, 1, 0], 4, [2, 9])).toEqual([
      { start: 0, end: 2, errors: 1, units: 2, errorRate: 0.5 },
      { start: 2, end: 4, errors: 1, units: 2, errorRate: 0.5 },
    ]);
    expect(windowRates([0], 0, [])).toEqual([{ start: 0, end: 0, errors: 0, units: 0, errorRate: null }]);
  });
});

describe("buildLongFixture", () => {
  const clips = [clip("fr-2", "fr", "deux mots"), clip("fr-1", "fr", "{450|quatre cent cinquante} euros"), clip("en-1", "en", "other")];
  const pcmOf = async (item: Clip) => Buffer.alloc(32_000, item.clipID.length);

  it("loops the language's clips in order until the reference reaches the byte target", async () => {
    const fixture = await buildLongFixture({ language: "fr", clips, pcmOf, targetReferenceBytes: 40, silenceMs: 500, preferredReference: (item) => (item.clipID === "fr-1" && "quatre cent cinquante euros") || undefined });
    expect(fixture.parts.map((part) => part.clipID)).toEqual(["fr-1", "fr-2", "fr-1"]);
    expect(fixture.reference).toBe("quatre cent cinquante euros deux mots quatre cent cinquante euros");
    expect(fixture.referenceBytes).toBe(65);
    expect(fixture.pcm.length).toBe(3 * (32_000 + 16_000));
    expect(fixture.parts[1]).toEqual({ clipID: "fr-2", startMs: 1500, endMs: 2500, firstUnit: 4, unitCount: 2 });
    expect(windowBoundaries(fixture.parts, 2000)).toEqual([6]);
    await expect(buildLongFixture({ language: "ja", clips, pcmOf, targetReferenceBytes: 1, silenceMs: 0, preferredReference: () => undefined })).rejects.toThrow("No clip in ja");
  });

  it("chooses the first variant unless a preferred one matches", () => {
    expect(chosenReference(clip("x", "fr", "{450|quatre cent} euros"), undefined, "fr")).toBe("450 euros");
    expect(chosenReference(clip("x", "fr", "{450|quatre cent} euros"), "quatre cent euros", "fr")).toBe("quatre cent euros");
    expect(chosenReference(clip("x", "fr", "{450|quatre cent} euros"), "nope", "fr")).toBe("450 euros");
  });

  it("joins Japanese without spaces and scores it by character", async () => {
    const fixture = await buildLongFixture({ language: "ja", clips: [clip("ja-1", "ja", "こんにちは")], pcmOf, targetReferenceBytes: 20, silenceMs: 0, preferredReference: () => undefined });
    expect(fixture.reference).toBe("こんにちはこんにちは");
    const score = scoreLong(fixture, "こんにちはこんにちわ", 60_000);
    expect([score.metric, score.errors, score.referenceLength]).toEqual(["cer", 1, 10]);
  });
});

describe("pacing", () => {
  it("pads the last chunk with silence", () => {
    const chunks = paddedChunks(Buffer.alloc(7000, 1), 200);
    expect(chunks.map((chunk) => chunk.length)).toEqual([6400, 6400]);
    expect(chunks[1]?.[599]).toBe(1);
    expect(chunks[1]?.[600]).toBe(0);
  });

  it("releases chunks on an absolute schedule with a pause after the named index", async () => {
    const { clock, slept } = fakeClock();
    const stats = { maxLagMs: 0 };
    const seen: number[] = [];
    for await (const chunk of pacedStream(4, 200, (index) => Buffer.from([index]), clock, stats, { afterIndex: 1, ms: 1000 })) {
      seen.push(chunk[0] ?? -1);
    }
    expect(seen).toEqual([0, 1, 2, 3]);
    expect(slept).toEqual([0, 200, 1000, 200, 200]);
    const all: Buffer[] = [];
    for await (const chunk of burst([Buffer.from([1]), Buffer.from([2])])) {
      all.push(chunk);
    }
    expect(all).toHaveLength(2);
  });
});

describe("stream summaries", () => {
  const timings = { startedAt: 0, headersAt: 100, firstDeltaAt: 900, requestEndAt: 1000, finalLineAt: 1400, endAt: 1410, bytesSent: 1, drains: 0, maxWriteWaitMs: 0 };

  it("says whether the answer streamed before the request ended", () => {
    const result: ProxyStreamResult = { outcome: { kind: "network", message: "x" }, text: "", deltas: [{ at: 900, length: 2 }], timings };
    expect(summarizeStream(result, 3.4)).toMatchObject({ headersBeforeRequestEnd: true, firstDeltaBeforeRequestEnd: true, endToFinalMs: 400, maxLagMs: 3, deltas: 1 });
    expect(summarizeStream({ ...result, timings: { ...timings, finalLineAt: null } }, 0).endToFinalMs).toBeNull();
  });

  it("retries only a refusal before any socket", () => {
    const refused = (status: number, deltas = 0): ProxyStreamResult => ({ outcome: { kind: "status", status, body: "" }, text: "", deltas: Array.from({ length: deltas }, () => ({ at: 0, length: 1 })), timings });
    expect([retriable(refused(503)), retriable(refused(502)), retriable(refused(504)), retriable(refused(401)), retriable(refused(503, 1))]).toEqual([true, true, true, false, false]);
  });
});
