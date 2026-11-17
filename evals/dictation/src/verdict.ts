import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { languages } from "./normalization.js";
import type { Language } from "./normalization.js";
import { milliseconds } from "./results.js";
import type { Run } from "./results.js";

const preregistrationSchema = z.strictObject({
  version: z.number().int(),
  maxGap: z.number().positive(),
  maxErrorRate: z.number().positive(),
  russianMaxRate: z.number().positive(),
  latencyP95MaxMs: z.number().positive(),
  maxErrors: z.number().int().nonnegative(),
  minClipSuccesses: z.strictObject({ numerator: z.number().int().positive(), denominator: z.number().int().positive() }),
  served: z.record(z.string(), z.strictObject({ modelID: z.string().min(1).nullable(), provider: z.string().min(1), upstreamModel: z.string().min(1) })),
  defaultModel: z.string().min(1),
  nextCandidate: z.string().min(1),
});

export type Preregistration = z.infer<typeof preregistrationSchema>;

export function loadPreregistration(file: string): { preregistration: Preregistration; hash: string } {
  const text = readFileSync(file, "utf8");
  return { preregistration: preregistrationSchema.parse(JSON.parse(text)), hash: createHash("sha256").update(text).digest("hex") };
}

export interface ModelVerdict {
  model: string;
  served: string;
  failedLanguages: Language[];
  overallPasses: boolean;
  russianPasses: boolean;
  latencyP95: Record<string, number | null>;
  latencyPasses: boolean;
  hallucinationWarning: boolean;
  passes: boolean;
}

export interface Verdict {
  decision: "confirm" | "replace" | "no model passes";
  model: string | null;
  provisional: boolean;
  models: ModelVerdict[];
}

function passesRate(rate: number | null, other: number | null, rules: Preregistration): boolean {
  if (rate === null || other === null) {
    return false;
  }
  return rate <= rules.maxErrorRate && rate <= other + rules.maxGap;
}

function assess(run: Run, other: Run, rules: Preregistration): ModelVerdict {
  const failedLanguages = languages.filter((language) => !passesRate(run.summary.languages[language].mean, other.summary.languages[language].mean, rules));
  const overallPasses = passesRate(run.summary.overallWer.mean, other.summary.overallWer.mean, rules);
  const russian = run.summary.languages.ru.mean;
  const russianPasses = russian !== null && russian <= rules.russianMaxRate && !failedLanguages.includes("ru");
  const latencies = (["webm", "mp4"] as const).map((container) => run.summary.latency[container]);
  const latencyPasses = latencies.every((entry) => entry !== undefined && entry.samples >= run.manifest.latencyRuns - rules.maxErrors && entry.p95 !== null && entry.p95 < rules.latencyP95MaxMs);
  return {
    model: run.manifest.model,
    served: `${run.summary.providers.join(", ")} ${run.summary.upstreamModels.join(", ")}`,
    failedLanguages,
    overallPasses,
    russianPasses,
    latencyP95: Object.fromEntries(Object.entries(run.summary.latency).map(([container, entry]) => [container, entry.p95])),
    latencyPasses,
    hallucinationWarning: run.summary.hallucinations.count > 0,
    passes: failedLanguages.length === 0 && overallPasses && russianPasses && latencyPasses,
  };
}

function comparisonProblem(runs: Run[], rules: Preregistration, preregistrationHash: string): string | null {
  const models = runs.map((run) => run.manifest.model).sort();
  if (runs.length !== 2 || models.join() !== [rules.defaultModel, rules.nextCandidate].sort().join()) {
    return `A verdict needs exactly one run of ${rules.defaultModel} and one of ${rules.nextCandidate}, got ${models.join(", ")}`;
  }
  const { numerator, denominator } = rules.minClipSuccesses;
  const failing = runs.filter(
    (run) =>
      run.summary.measuredErrors > rules.maxErrors ||
      Object.values(run.summary.clipSuccesses).some((count) => count * denominator < run.manifest.reps * numerator) ||
      languages.some((language) => run.summary.languages[language].mean === null),
  );
  if (failing.length > 0) {
    return `Relaunch (more than ${rules.maxErrors} failure, a clip under ${numerator}/${denominator} of its repetitions, or a language without results): ${failing.map((run) => run.manifest.label).join(", ")}`;
  }
  const unproven = runs.filter((run) => {
    const expected = rules.served[run.manifest.model];
    const mismatches = run.summary.errors.byKind.servedModelMismatch ?? 0;
    return mismatches > 0 || run.summary.providers.join() !== expected?.provider || run.summary.upstreamModels.join() !== expected.upstreamModel;
  });
  if (unproven.length > 0) {
    return `Served identity differs from the preregistered one: ${unproven.map((run) => `${run.manifest.label} served ${run.summary.providers.join(", ")} ${run.summary.upstreamModels.join(", ")}`).join("; ")}`;
  }
  const [first, second] = runs.map((run) => run.manifest);
  const keys = ["datasetHash", "normalizationVersion", "reps", "latencyRuns", "routeVersion", "client", "endpoint", "location", "timeoutMs", "accuracyAttempts", "harnessHash"] as const;
  const differing = keys.filter((key) => first?.[key] !== second?.[key]);
  if (differing.length > 0) {
    return `Runs are not comparable: ${differing.join(", ")} differ`;
  }
  if (runs.some((run) => run.manifest.preregistrationHash !== preregistrationHash)) {
    return "A run was made under a different preregistration";
  }
  return null;
}

export function decide(runs: Run[], rules: Preregistration, preregistrationHash: string): Verdict {
  const problem = comparisonProblem(runs, rules, preregistrationHash);
  if (problem) {
    throw new Error(problem);
  }
  const [first, second] = runs as [Run, Run];
  const models = [assess(first, second, rules), assess(second, first, rules)];
  const provisional = runs.some((run) => run.manifest.synthetic);
  const verdict = (decision: Verdict["decision"], model: string | null): Verdict => ({ decision, model, provisional, models });
  if (models.find((entry) => entry.model === rules.defaultModel)?.passes) {
    return verdict("confirm", rules.defaultModel);
  }
  if (models.find((entry) => entry.model === rules.nextCandidate)?.passes) {
    return verdict("replace", rules.nextCandidate);
  }
  return verdict("no model passes", null);
}

export function verdictMarkdown(verdict: Verdict, rules: Preregistration): string {
  const rows = verdict.models.map((entry) => {
    let failed = "none";
    if (entry.failedLanguages.length > 0) {
      failed = entry.failedLanguages.join(", ");
    }
    const p95 = Object.entries(entry.latencyP95).map(([container, value]) => `${container} ${milliseconds(value)}`);
    return `| ${entry.model} | ${entry.served} | ${failed} | ${String(entry.overallPasses)} | ${String(entry.russianPasses)} | ${p95.join(", ")} (${String(entry.latencyPasses)}) | ${String(entry.hallucinationWarning)} |`;
  });
  let title: string = verdict.decision;
  if (verdict.model) {
    title = `${verdict.decision} ${verdict.model}`;
  }
  let provisional = "";
  if (verdict.provisional) {
    provisional = "\n\n**Provisional:** at least one run used synthetic clips. Re-run on consented human recordings before acting on this verdict.";
  }
  return [
    `# Dictation verdict: ${title}`,
    "",
    `Preregistered rules: each language and the overall WER at most ${rules.maxErrorRate * 100}% and within ${rules.maxGap * 100} points of the better model; Russian at most ${rules.russianMaxRate * 100}%; 15-second clip p95 below ${rules.latencyP95MaxMs} ms in every container; at most ${rules.maxErrors} failure per run and every clip successful in at least ${rules.minClipSuccesses.numerator}/${rules.minClipSuccesses.denominator} of its repetitions and every language measured; served provider and upstream model must match the preregistered ones. Hallucination on silence or noise is a hard warning.${provisional}`,
    "",
    "| Model | Served by | Failed languages | Overall | Russian | Latency p95 (passes) | Hallucination warning |",
    "|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
