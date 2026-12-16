import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataDirectory, loadManifest } from "../../src/dataset.js";
import type { ExtraManifest } from "../../src/realtime/extraDataset.js";
import { loadRealtimePreregistration } from "../../src/realtime/preregistration.js";
import { extraDatasetHash, plannedSessions, runRealtime } from "../../src/realtime/run.js";
import { bandOf, summarizeRealtime } from "../../src/realtime/summary.js";
import type { RealtimeRunError, RealtimeSample } from "../../src/realtime/summary.js";
import { classifyTinfoilError } from "../../src/realtime/tinfoil.js";
import { fakeConnection, fakeSocket, instantClock } from "./helpers/fakeRealtime.js";

const { preregistration } = loadRealtimePreregistration(path.join(import.meta.dirname, "..", "..", "preregistration-realtime.json"));
const rules = { ...preregistration, reps: 1, latencyRuns: 2 };
const full = loadManifest();
const base = { ...full, clips: full.clips.filter((clip) => clip.clipID.startsWith("fr-1-") || clip.clipID === "silence.webm" || full.latencyClipIDs.includes(clip.clipID)) };

function extraSet(): { manifest: ExtraManifest; directory: string } {
  const directory = mkdtempSync(path.join(tmpdir(), "extra-"));
  writeFileSync(path.join(directory, "vi-1-lily.wav"), "RIFF");
  const manifest: ExtraManifest = {
    version: 1,
    clips: [{ clipID: "vi-1-lily", language: "vi", file: "vi-1-lily.wav", durationSeconds: 3, reference: "Tạo liên kết thanh toán", voice: "lily", tags: [], provenance: { kind: "synthetic-tts", tool: "ElevenLabs", consent: "n/a" } }],
  };
  return { manifest, directory };
}

describe("the realtime run", () => {
  it("runs every planned session once, decodes each clip once and scores the final text", async () => {
    const extra = extraSet();
    const decoded: string[] = [];
    const samples: RealtimeSample[] = [];
    const errors: RealtimeRunError[] = [];
    const replies = new Map([["silence.webm", ""], ["vi-1-lily", "건축 중단"]]);
    let current = "";
    const connection = fakeConnection(() => fakeSocket(replies.get(current) ?? "Crée un lien de paiement de 450 euros pour Northwind Bakery."));
    const result = await runRealtime({
      base,
      baseDirectory: dataDirectory,
      extra,
      connection,
      decode: async (file) => {
        decoded.push(path.basename(file));
        current = path.basename(file).replace(/\.wav$/, "");
        return Buffer.alloc(16000);
      },
      classifyError: classifyTinfoilError,
      preregistration: rules,
      clock: instantClock,
      onSample: (sample) => samples.push(sample),
      onError: (error) => errors.push(error),
    });
    expect(plannedSessions(base, extra.manifest, rules)).toBe(4 + 2 * 2);
    expect(result.samples.length + result.errors.length).toBe(8 + 2);
    expect(new Set(decoded).size).toBe(decoded.length);
    expect(samples).toEqual(result.samples);
    const french = result.samples.find((sample) => sample.clipID === "fr-1-eric.webm");
    expect(french?.errorRate).toBe(0);
    expect(french?.pcmSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(result.samples.filter((sample) => sample.kind === "warmup")).toHaveLength(2);
    expect(result.samples.filter((sample) => sample.kind === "latency")).toHaveLength(4);
    expect(result.samples.find((sample) => sample.kind === "extra")?.container).toBe("wav");
    expect(errors).toEqual([]);
    expect(result.samples.every((sample) => !Number.isNaN(Date.parse(sample.startedAt)) && sample.startedAt <= sample.endedAt)).toBe(true);
    expect(extraDatasetHash(extra.manifest, extra.directory)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("records a failed session as an error with its kind, without retrying", async () => {
    const errors: RealtimeRunError[] = [];
    const connection = fakeConnection(() => fakeSocket("x", "errorEvent"));
    const onlyFrench = { ...base, clips: base.clips.filter((clip) => clip.clipID === "fr-1-eric.webm" || full.latencyClipIDs.includes(clip.clipID)) };
    await runRealtime({ base: onlyFrench, baseDirectory: dataDirectory, connection, decode: async () => Buffer.alloc(8000), classifyError: classifyTinfoilError, preregistration: { ...rules, latencyRuns: 1 }, clock: instantClock, onSample: () => undefined, onError: (error) => errors.push(error) });
    expect(connection.sockets).toHaveLength(1 + 2 * 2);
    expect(errors.map((error) => error.errorKind)).toEqual(Array(5).fill("upstreamError"));
    expect(errors.every((error) => error.sessionID?.startsWith("sess-") && error.startedAt <= error.endedAt)).toBe(true);
    const harness: RealtimeRunError[] = [];
    await runRealtime({ base: onlyFrench, baseDirectory: dataDirectory, connection, decode: async () => Promise.reject(new Error("no ffmpeg")), classifyError: classifyTinfoilError, preregistration: { ...rules, latencyRuns: 1 }, clock: instantClock, onSample: () => undefined, onError: (error) => harness.push(error) });
    expect(harness[0]?.errorKind).toBe("harness");
  });
});

it("decodes an out-of-coverage clip apart from a base clip with the same ID", async () => {
  const extra = extraSet();
  const onlyFrench = { ...base, latencyClipIDs: [], clips: base.clips.filter((clip) => clip.clipID === "fr-1-eric.webm") };
  const clash = { ...extra, manifest: { ...extra.manifest, clips: extra.manifest.clips.map((clip) => ({ ...clip, clipID: "fr-1-eric.webm" })) } };
  const decoded: string[] = [];
  await runRealtime({ base: onlyFrench, baseDirectory: dataDirectory, extra: clash, connection: fakeConnection(() => fakeSocket("x")), decode: async (file) => {
    decoded.push(path.basename(file));
    return Buffer.alloc(8000);
  }, classifyError: classifyTinfoilError, preregistration: { ...rules, latencyRuns: 0 }, clock: instantClock, onSample: () => undefined, onError: () => undefined });
  expect(decoded.sort()).toEqual(["fr-1-eric.webm", "vi-1-lily.wav"]);
});

it("records a socket that never opens as a timeout", async () => {
  const errors: RealtimeRunError[] = [];
  const onlyFrench = { ...base, latencyClipIDs: [], clips: base.clips.filter((clip) => clip.clipID === "fr-1-eric.webm") };
  const stalled = fakeConnection(() => fakeSocket("x"), { open: () => new Promise(() => undefined) });
  await runRealtime({ base: onlyFrench, baseDirectory: dataDirectory, connection: stalled, decode: async () => Buffer.alloc(8000), classifyError: classifyTinfoilError, preregistration: { ...rules, reps: 1, latencyRuns: 0, sessionMarginMs: 20 }, clock: instantClock, onSample: () => undefined, onError: (error) => errors.push(error) });
  expect(errors.map((error) => error.errorKind)).toEqual(["timeout"]);
});

describe("the realtime summary", () => {
  const sample = (overrides: Partial<RealtimeSample>): RealtimeSample => ({
    kind: "accuracy", clipID: "c", language: "en", container: "webm", index: 0, reference: "a b", text: "a b", normalizedReference: "a b", normalizedHypothesis: "a b",
    errors: 0, referenceLength: 2, errorRate: 0, hallucinated: false, sessionID: "s", startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:04.000Z", openMs: 1, connectMs: 600, firstDeltaMs: 900, endToDoneMs: 500, wallMs: 4000, maxLagMs: 1, deltas: 2, usage: null, pcmSha256: "h", ...overrides,
  });

  it("bands out-of-coverage transcripts by their rate", () => {
    expect(bandOf({ normalizedHypothesis: "", errorRate: 1 }, rules.bands)).toBe("empty");
    expect(bandOf({ normalizedHypothesis: "a", errorRate: 0.1 }, rules.bands)).toBe("correct");
    expect(bandOf({ normalizedHypothesis: "a", errorRate: 0.4 }, rules.bands)).toBe("partial");
    expect(bandOf({ normalizedHypothesis: "a", errorRate: 2 }, rules.bands)).toBe("garbage");
    expect(bandOf({ normalizedHypothesis: "a", errorRate: null }, rules.bands)).toBe("garbage");
  });

  it("pools rates per repetition, counts hallucinations, latency percentiles, failures and bands", () => {
    const summary = summarizeRealtime(
      [
        sample({ errors: 1 }),
        sample({ language: "ja", errors: 1, referenceLength: 10 }),
        sample({ language: "none", referenceLength: 0, errorRate: null, hallucinated: true, clipID: "noise" }),
        sample({ kind: "latency", endToDoneMs: 400 }),
        sample({ kind: "latency", endToDoneMs: 900, firstDeltaMs: null }),
        sample({ kind: "latency", endToDoneMs: 50, normalizedHypothesis: "" }),
        sample({ kind: "extra", language: "pl", errors: 3, errorRate: 1.5, normalizedHypothesis: "x" }),
      ],
      [
        { clipID: "c", kind: "warmup", index: -1, errorKind: "timeout", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" },
        { clipID: "c", kind: "accuracy", index: 0, errorKind: "upstreamClosed", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" },
        { clipID: "pl-1", kind: "extra", index: 0, errorKind: "timeout", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" },
      ],
      1,
      20,
      rules.bands,
    );
    expect(summary.languages.en?.mean).toBe(0.5);
    expect(summary.languages.ja?.metric).toBe("cer");
    expect(summary.languages.ru?.mean).toBeNull();
    expect(summary.overallWer.mean).toBe(0.5);
    expect(summary.hallucinations).toEqual({ count: 1, samples: 1, clipIDs: ["noise"] });
    expect(summary.latency.endToDone).toEqual({ samples: 2, p50: 400, p95: 900 });
    expect(summary.latency.firstDelta.samples).toBe(1);
    expect(summary.failures).toEqual({ count: 2, planned: 20, byKind: { upstreamClosed: 1, emptyTranscript: 1 }, warmups: 1, extra: 1 });
    expect(summary.extra.pl).toEqual({ samples: 1, rate: 1.5, bands: { empty: 0, correct: 0, partial: 0, garbage: 1 } });
  });
});
