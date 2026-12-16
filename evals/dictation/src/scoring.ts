import { languages, usesCharacters } from "./normalization.js";
import type { Language } from "./normalization.js";
import type { AccuracySample, LatencySample, RunResult } from "./runner.js";
import type { LanguageSummary, RateSummary, Summary } from "./summary.js";

export interface RunPlan {
  reps: number;
  accuracyClipIDs: string[];
}

export function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(1, Math.ceil(fraction * sorted.length)) - 1] ?? null;
}

export function spread(rates: (number | null)[]): RateSummary {
  const present = rates.filter((rate): rate is number => rate !== null);
  if (present.length === 0) {
    return { mean: null, stddev: null, perRep: rates };
  }
  const mean = present.reduce((sum, rate) => sum + rate, 0) / present.length;
  const variance = present.reduce((sum, rate) => sum + (rate - mean) ** 2, 0) / present.length;
  return { mean, stddev: Math.sqrt(variance), perRep: rates };
}

export function pooledRate(samples: Pick<AccuracySample, "errors" | "referenceLength">[]): number | null {
  const referenceLength = samples.reduce((sum, sample) => sum + sample.referenceLength, 0);
  if (referenceLength === 0) {
    return null;
  }
  return samples.reduce((sum, sample) => sum + sample.errors, 0) / referenceLength;
}

function perRep(samples: AccuracySample[], reps: number, keep: (sample: AccuracySample) => boolean): (number | null)[] {
  return Array.from({ length: reps }, (_, rep) => pooledRate(samples.filter((sample) => sample.rep === rep && keep(sample))));
}

function latencyByContainer(samples: LatencySample[]): Summary["latency"] {
  const containers = [...new Set(samples.map((sample) => sample.container))];
  return Object.fromEntries(
    containers.map((container) => {
      const matching = samples.filter((sample) => sample.container === container);
      const latencies = matching.map((sample) => sample.latencyMs);
      return [container, { codec: matching[0]?.codec ?? "unknown", samples: matching.length, p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), clipSeconds: matching[0]?.durationSeconds ?? null }];
    }),
  );
}

export function summarize(result: RunResult, plan: RunPlan): Summary {
  const reps = plan.reps;
  const accuracy = result.accuracy;
  const languageSummaries = Object.fromEntries(
    languages.map((language) => {
      let metric: LanguageSummary["metric"] = "wer";
      if (usesCharacters(language)) {
        metric = "cer";
      }
      const matching = accuracy.filter((sample) => sample.language === language);
      return [language, { metric, samples: matching.length, ...spread(perRep(accuracy, reps, (sample) => sample.language === language)) }];
    }),
  ) as Record<Language, LanguageSummary>;
  const spaced = (sample: AccuracySample) => sample.language !== "none" && !usesCharacters(sample.language);
  const silenceSamples = accuracy.filter((sample) => sample.referenceLength === 0);
  const hallucinated = silenceSamples.filter((sample) => sample.hallucinated);
  const byKind: Summary["errors"]["byKind"] = {};
  for (const error of result.errors) {
    byKind[error.errorKind] = (byKind[error.errorKind] ?? 0) + 1;
  }
  const billed = [...accuracy, ...result.latency];
  const measured = result.latency.filter((sample) => sample.kind === "latency");
  return {
    measuredErrors: result.errors.filter((error) => error.phase !== "warmup").length,
    clipSuccesses: Object.fromEntries(plan.accuracyClipIDs.map((clipID) => [clipID, accuracy.filter((sample) => sample.clipID === clipID).length])),
    languages: languageSummaries,
    overallWer: spread(perRep(accuracy, reps, spaced)),
    hallucinations: { count: hallucinated.length, samples: silenceSamples.length, clipIDs: [...new Set(hallucinated.map((sample) => sample.clipID))] },
    latency: latencyByContainer(measured),
    errors: { count: result.errors.length, byKind },
    totals: { seconds: billed.reduce((sum, sample) => sum + sample.seconds, 0), cost: billed.reduce((sum, sample) => sum + sample.cost, 0) },
    providers: [...new Set(billed.map((sample) => sample.provider))],
    upstreamModels: [...new Set(billed.map((sample) => sample.upstreamModel))],
  };
}
