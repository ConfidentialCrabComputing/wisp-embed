import { describe, expect, it } from "vitest";
import { scoreClip } from "../src/metrics.js";
import type { ClipLanguage } from "../src/normalization.js";
import type { AccuracySample, LatencySample, RunResult } from "../src/runner.js";
import { percentile, summarize } from "../src/scoring.js";

function accuracy(clipID: string, language: ClipLanguage, rep: number, reference: string, text: string): AccuracySample {
  return {
    kind: "accuracy",
    clipID,
    language,
    container: "webm",
    rep,
    reference,
    text,
    servedModel: "whisper",
    provider: "redpill",
    upstreamModel: "openai/whisper-large-v3",
    seconds: 2,
    cost: 0.001,
    latencyMs: 500,
    attempts: 1,
    ...scoreClip(reference, text, language),
  };
}

function latency(container: "webm" | "mp4", run: number, latencyMs: number): LatencySample {
  let kind: LatencySample["kind"] = "latency";
  if (run < 0) {
    kind = "warmup";
  }
  return { kind, clipID: `en-latency.${container}`, container, codec: container, text: "words", attempts: 1, servedModel: "whisper", provider: "redpill", upstreamModel: "openai/whisper-large-v3", run, latencyMs, durationSeconds: 14.6, seconds: 15, cost: 0.0015 };
}

describe("percentile", () => {
  it("uses the nearest rank", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5], 0.95)).toBe(5);
    const ten = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
    expect(percentile(ten, 0.5)).toBe(5);
    expect(percentile(ten, 0.95)).toBe(10);
  });
});

describe("summarize", () => {
  const result: RunResult = {
    accuracy: [
      accuracy("en-1", "en", 0, "one two three four", "one two three four"),
      accuracy("en-2", "en", 0, "a b", "a"),
      accuracy("en-1", "en", 1, "one two three four", "one two"),
      accuracy("en-2", "en", 1, "a b", "a b"),
      accuracy("ru-1", "ru", 0, "да нет", "да нет"),
      accuracy("ja-1", "ja", 0, "東京都", "東京"),
      accuracy("silence", "none", 0, "", "Thank you."),
      accuracy("silence", "none", 1, "", ""),
    ],
    latency: [latency("webm", -1, 9000), latency("webm", 0, 900), latency("webm", 1, 1100), latency("mp4", 0, 1500)],
    errors: [{ clipID: "de-1", phase: "accuracy", index: 0, errorKind: "server", message: "HTTP 502" }],
  };
  const plan = { reps: 2, accuracyClipIDs: ["en-1", "en-2", "ru-1", "ja-1", "silence", "de-1"] };
  const summary = summarize(result, plan);

  it("pools errors over reference words per language and rep", () => {
    expect(summary.languages.en.perRep).toEqual([1 / 6, 2 / 6]);
    expect(summary.languages.en.mean).toBeCloseTo(0.25);
    expect(summary.languages.en.stddev).toBeCloseTo(1 / 12);
    expect(summary.languages.en.samples).toBe(4);
    expect(summary.languages.ru.perRep).toEqual([0, null]);
    expect(summary.languages.ru.mean).toBe(0);
    expect(summary.languages.de).toMatchObject({ mean: null, stddev: null, samples: 0, metric: "wer" });
    expect(summary.languages.ja).toMatchObject({ metric: "cer", mean: 1 / 3 });
  });

  it("pools only space-delimited languages into the overall WER", () => {
    expect(summary.overallWer.perRep).toEqual([1 / 8, 2 / 6]);
  });

  it("counts hallucinations on empty references only", () => {
    expect(summary.hallucinations).toEqual({ count: 1, samples: 2, clipIDs: ["silence"] });
  });

  it("reports latency percentiles per container", () => {
    expect(summary.latency.webm).toEqual({ codec: "webm", samples: 2, p50: 900, p95: 1100, clipSeconds: 14.6 });
    expect(summary.latency.mp4).toMatchObject({ samples: 1, p95: 1500 });
  });

  it("counts failures, per-clip successes and the served identity, and totals billed usage", () => {
    expect(summary.errors).toEqual({ count: 1, byKind: { server: 1 } });
    expect(summary.measuredErrors).toBe(1);
    expect(summary.clipSuccesses).toEqual({ "en-1": 2, "en-2": 2, "ru-1": 1, "ja-1": 1, silence: 2, "de-1": 0 });
    expect(summary.totals.seconds).toBe(8 * 2 + 4 * 15);
    expect(summary.totals.cost).toBeCloseTo(0.008 + 0.006);
    expect(summary.providers).toEqual(["redpill"]);
    expect(summary.upstreamModels).toEqual(["openai/whisper-large-v3"]);
  });

  it("does not count warm-up failures as measured errors", () => {
    const warmupFailure = { clipID: "en-latency.webm", phase: "warmup" as const, index: -1, errorKind: "timeout" as const, message: "slow" };
    expect(summarize({ ...result, errors: [warmupFailure] }, plan).measuredErrors).toBe(0);
  });
});
