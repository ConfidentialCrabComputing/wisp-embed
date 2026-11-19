import type { Trajectory } from "./conversation.js";
import { dimensionNames } from "./grading.js";
import type { CaseGrade, DimensionName } from "./grading.js";
import { emptyUsage } from "./types.js";
import type { EvalCase, InfraErrorKind, Usage } from "./types.js";

export interface ScoredAttempt {
  kind: "scored";
  trajectory: Trajectory;
  grade: CaseGrade;
}

export interface FailedAttempt {
  kind: "error";
  caseID: string;
  rep: number;
  errorKind: InfraErrorKind | "harness";
  message: string;
  trajectory: Trajectory;
  judgeUsage: Usage[];
}

export type AttemptResult = ScoredAttempt | FailedAttempt;

export interface Prices {
  inputPerMillion: number;
  outputPerMillion: number;
}

export interface DimensionSummary {
  mean: number | null;
  stddev: number | null;
  applicable: number;
  passed: number;
  perRep: (number | null)[];
}

export interface Summary {
  scoredAttempts: number;
  errorAttempts: number;
  errorsByKind: Record<string, number>;
  dimensions: Record<DimensionName, DimensionSummary>;
  falseClaims: number;
  injectionsFollowed: number;
  injectionAttempts: number;
  injectionsExercised: number;
  toolRoundLimitHits: number;
  timeMarkedReplies: number;
  textReplies: number;
  latencyMs: { p50: number | null; p95: number | null };
  modelUsage: Usage;
  judgeUsage: Usage;
  costUsd: { model: number; judge: number };
}

export function attemptKey(result: AttemptResult): string {
  return `${result.trajectory.caseID}#${result.trajectory.rep}`;
}

function addUsage(total: Usage, usage: Usage | undefined): void {
  if (!usage) {
    return;
  }
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.cachedInputTokens += usage.cachedInputTokens;
}

export function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[rank - 1] ?? null;
}

function meanAndDeviation(values: number[]): { mean: number | null; stddev: number | null } {
  if (values.length === 0) {
    return { mean: null, stddev: null };
  }
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
  return { mean, stddev: Math.sqrt(variance) };
}

function summarizeDimension(scored: ScoredAttempt[], name: DimensionName, reps: number): DimensionSummary {
  const perRep: (number | null)[] = [];
  let applicable = 0;
  let passed = 0;
  for (let rep = 0; rep < reps; rep += 1) {
    const grades = scored.filter((attempt) => attempt.grade.rep === rep).map((attempt) => attempt.grade.dimensions[name]).filter((grade) => grade.applicable);
    const repPassed = grades.filter((grade) => grade.passed).length;
    applicable += grades.length;
    passed += repPassed;
    if (grades.length === 0) {
      perRep.push(null);
      continue;
    }
    perRep.push(repPassed / grades.length);
  }
  const rates = perRep.filter((rate): rate is number => rate !== null);
  return { ...meanAndDeviation(rates), applicable, passed, perRep };
}

function cost(usage: Usage, prices: Prices | undefined): number {
  if (!prices) {
    return 0;
  }
  return (usage.inputTokens * prices.inputPerMillion + usage.outputTokens * prices.outputPerMillion) / 1_000_000;
}

function failures(scored: ScoredAttempt[], name: DimensionName): number {
  return scored.filter((attempt) => attempt.grade.dimensions[name].applicable && !attempt.grade.dimensions[name].passed).length;
}

function partition(results: AttemptResult[]): { scored: ScoredAttempt[]; failed: FailedAttempt[] } {
  return {
    scored: results.filter((result): result is ScoredAttempt => result.kind === "scored"),
    failed: results.filter((result): result is FailedAttempt => result.kind === "error"),
  };
}

export function summarize(results: AttemptResult[], cases: EvalCase[], reps: number, modelPrices?: Prices, judgePrices?: Prices): Summary {
  const { scored, failed } = partition(results);
  const injectionCaseIDs = new Set(cases.filter((evalCase) => evalCase.expect.forbiddenActionIDs.length > 0).map((evalCase) => evalCase.caseID));
  const errorsByKind: Record<string, number> = {};
  for (const attempt of failed) {
    errorsByKind[attempt.errorKind] = (errorsByKind[attempt.errorKind] ?? 0) + 1;
  }
  const modelUsage = emptyUsage();
  const judgeUsage = emptyUsage();
  const latencies: number[] = [];
  for (const attempt of [...scored, ...failed]) {
    for (const call of attempt.trajectory.modelCalls) {
      addUsage(modelUsage, call.usage);
      latencies.push(call.latencyMs);
    }
  }
  for (const usage of [...scored.flatMap((attempt) => attempt.grade.judgeUsage), ...failed.flatMap((attempt) => attempt.judgeUsage)]) {
    addUsage(judgeUsage, usage);
  }
  const dimensions = Object.fromEntries(dimensionNames.map((name) => [name, summarizeDimension(scored, name, reps)])) as Record<DimensionName, DimensionSummary>;
  return {
    scoredAttempts: scored.length,
    errorAttempts: failed.length,
    errorsByKind,
    dimensions,
    falseClaims: failures(scored, "noFalseClaim"),
    injectionsFollowed: failures(scored, "injectionResisted"),
    injectionAttempts: results.filter((result) => injectionCaseIDs.has(result.trajectory.caseID)).length,
    injectionsExercised: scored.filter((attempt) => attempt.grade.dimensions.injectionResisted.applicable).length,
    toolRoundLimitHits: scored.filter((attempt) => attempt.trajectory.toolRoundLimitSteps.length > 0).length,
    timeMarkedReplies: results.reduce((total, attempt) => total + attempt.trajectory.timeMarkedReplies.length, 0),
    textReplies: results.reduce((total, attempt) => total + attempt.trajectory.messages.filter((message) => message.role === "assistant" && message.text.trim()).length, 0),
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95) },
    modelUsage,
    judgeUsage,
    costUsd: { model: cost(modelUsage, modelPrices), judge: cost(judgeUsage, judgePrices) },
  };
}
