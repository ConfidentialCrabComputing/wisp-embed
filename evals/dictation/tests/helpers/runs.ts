import { languages, usesCharacters } from "../../src/normalization.js";
import type { Language } from "../../src/normalization.js";
import type { Run, RunManifest } from "../../src/results.js";
import type { LanguageSummary, Summary } from "../../src/summary.js";

export function manifestFor(model: string, overrides: Partial<RunManifest> = {}): RunManifest {
  return {
    label: `${model}-run`,
    createdAt: "2026-11-16T00:00:00.000Z",
    client: "proxy",
    model,
    endpoint: "https://proxy.test",
    headerNames: [],
    location: "eu-west",
    routeVersion: "v1",
    timeoutMs: 30000,
    accuracyAttempts: 3,
    reps: 3,
    latencyRuns: 10,
    datasetHash: "dataset",
    normalizationVersion: 1,
    preregistrationHash: "prereg",
    synthetic: false,
    gitCommit: "commit",
    harnessHash: "harness",
    ...overrides,
  };
}

function upstreamOf(model: string): string {
  if (model === "voxtral") {
    return "mistralai/voxtral-small-24b-2507";
  }
  return "openai/whisper-large-v3";
}

export function summaryWith(rate: number, overrides: Partial<Summary> = {}, perLanguage: Partial<Record<Language, number | null>> = {}): Summary {
  const entries = languages.map((language): [Language, LanguageSummary] => {
    let metric: LanguageSummary["metric"] = "wer";
    if (usesCharacters(language)) {
      metric = "cer";
    }
    let mean: number | null = rate;
    if (language in perLanguage) {
      mean = perLanguage[language] ?? null;
    }
    return [language, { metric, samples: 15, mean, stddev: 0, perRep: [mean] }];
  });
  return {
    measuredErrors: 0,
    clipSuccesses: { "en-1": 3, "ru-1": 3 },
    languages: Object.fromEntries(entries) as Record<Language, LanguageSummary>,
    overallWer: { mean: rate, stddev: 0, perRep: [rate] },
    hallucinations: { count: 0, samples: 9, clipIDs: [] },
    latency: { webm: { codec: "opus", samples: 10, p50: 800, p95: 1200, clipSeconds: 14.6 }, mp4: { codec: "mp4a.40.2", samples: 10, p50: 900, p95: 1300, clipSeconds: 14.6 } },
    errors: { count: 0, byKind: {} },
    totals: { seconds: 100, cost: 0.01 },
    providers: ["redpill"],
    upstreamModels: [],
    ...overrides,
  };
}

export function runOf(model: string, summary: Summary, overrides: Partial<RunManifest> = {}, upstreamModels: string[] = [upstreamOf(model)]): Run {
  return { manifest: manifestFor(model, overrides), summary: { ...summary, upstreamModels } };
}
