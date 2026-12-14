import { z } from "zod";
import { languages, usesCharacters } from "../normalization.js";
import { percentile, pooledRate, spread } from "../scoring.js";
import type { RealtimePreregistration } from "./preregistration.js";

export const realtimeSampleSchema = z.object({
  kind: z.enum(["accuracy", "latency", "warmup", "extra"]),
  clipID: z.string(),
  language: z.string(),
  container: z.string(),
  index: z.number().int(),
  reference: z.string(),
  text: z.string(),
  normalizedReference: z.string(),
  normalizedHypothesis: z.string(),
  errors: z.number().int().nonnegative(),
  referenceLength: z.number().int().nonnegative(),
  errorRate: z.number().nonnegative().nullable(),
  hallucinated: z.boolean(),
  sessionID: z.string(),
  startedAt: z.string(),
  endedAt: z.string(),
  openMs: z.number().nonnegative(),
  connectMs: z.number().nonnegative(),
  firstDeltaMs: z.number().nullable(),
  endToDoneMs: z.number().nonnegative(),
  wallMs: z.number().nonnegative(),
  maxLagMs: z.number().nonnegative(),
  deltas: z.number().int().nonnegative(),
  usage: z.object({ promptTokens: z.number().int(), completionTokens: z.number().int() }).nullable(),
  pcmSha256: z.string(),
});

export const realtimeErrorSchema = z.object({
  clipID: z.string(),
  kind: z.enum(["accuracy", "latency", "warmup", "extra"]),
  index: z.number().int(),
  errorKind: z.string(),
  message: z.string(),
  sessionID: z.string().nullable(),
  startedAt: z.string(),
  endedAt: z.string(),
});

export type RealtimeSample = z.infer<typeof realtimeSampleSchema>;
export type RealtimeRunError = z.infer<typeof realtimeErrorSchema>;

export type Band = "empty" | "correct" | "partial" | "garbage";

const percentiles = (values: number[]) => ({ samples: values.length, p50: percentile(values, 0.5), p95: percentile(values, 0.95) });

export function bandOf(sample: Pick<RealtimeSample, "normalizedHypothesis" | "errorRate">, bands: RealtimePreregistration["bands"]): Band {
  if (sample.normalizedHypothesis === "") {
    return "empty";
  }
  const rate = sample.errorRate ?? 1;
  if (rate <= bands.correctMax) {
    return "correct";
  }
  if (rate > bands.garbageMin) {
    return "garbage";
  }
  return "partial";
}

/*
 * Recomputes a realtime run's figures from its raw samples and errors: the
 * final WER (CER for ja) per base language, pooled per repetition then
 * averaged; hallucinations on the silence and noise controls; nearest-rank
 * percentiles of the latency clips; failures outside warm-ups over the
 * planned sessions; and, per out-of-coverage language, the mean rate and
 * how many transcripts fell in each band.
 */
export function summarizeRealtime(samples: RealtimeSample[], errors: RealtimeRunError[], reps: number, planned: number, bands: RealtimePreregistration["bands"]) {
  const accuracy = samples.filter((sample) => sample.kind === "accuracy");
  const byRep = (keep: (sample: RealtimeSample) => boolean) => Array.from({ length: reps }, (_, rep) => pooledRate(accuracy.filter((sample) => sample.index === rep && keep(sample))));
  const languageSummaries = Object.fromEntries(
    languages.map((language) => {
      let metric = "wer";
      if (usesCharacters(language)) {
        metric = "cer";
      }
      return [language, { metric, samples: accuracy.filter((sample) => sample.language === language).length, ...spread(byRep((sample) => sample.language === language)) }];
    }),
  );
  const controls = accuracy.filter((sample) => sample.referenceLength === 0);
  const hallucinated = controls.filter((sample) => sample.hallucinated);
  const latencyRuns = samples.filter((sample) => sample.kind === "latency");
  const latency = latencyRuns.filter((sample) => sample.normalizedHypothesis !== "");
  const emptyLatency: RealtimeRunError[] = latencyRuns.filter((sample) => sample.normalizedHypothesis === "").map((sample) => ({ clipID: sample.clipID, kind: "latency", index: sample.index, errorKind: "emptyTranscript", message: "A latency sample returned no text", sessionID: sample.sessionID, startedAt: sample.startedAt, endedAt: sample.endedAt }));
  const extra = samples.filter((sample) => sample.kind === "extra");
  const extraLanguages = [...new Set(extra.map((sample) => sample.language))].sort();
  const decisive = [...errors.filter((error) => error.kind === "accuracy" || error.kind === "latency"), ...emptyLatency];
  return {
    languages: languageSummaries,
    overallWer: spread(byRep((sample) => sample.language !== "none" && !usesCharacters(sample.language))),
    hallucinations: { count: hallucinated.length, samples: controls.length, clipIDs: [...new Set(hallucinated.map((sample) => sample.clipID))] },
    latency: {
      endToDone: percentiles(latency.map((sample) => sample.endToDoneMs)),
      connect: percentiles(latency.map((sample) => sample.connectMs)),
      firstDelta: percentiles(latency.flatMap((sample) => sample.firstDeltaMs ?? [])),
    },
    failures: {
      count: decisive.length,
      planned,
      byKind: Object.fromEntries([...new Set(decisive.map((error) => error.errorKind))].map((kind) => [kind, decisive.filter((error) => error.errorKind === kind).length])),
      warmups: errors.filter((error) => error.kind === "warmup").length,
      extra: errors.filter((error) => error.kind === "extra").length,
    },
    extra: Object.fromEntries(
      extraLanguages.map((language) => {
        const matching = extra.filter((sample) => sample.language === language);
        const counts: Record<Band, number> = { empty: 0, correct: 0, partial: 0, garbage: 0 };
        for (const sample of matching) {
          counts[bandOf(sample, bands)] += 1;
        }
        return [language, { samples: matching.length, rate: pooledRate(matching), bands: counts }];
      }),
    ),
  };
}

export type RealtimeSummary = ReturnType<typeof summarizeRealtime>;
