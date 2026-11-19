import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { dimensionNames } from "./grading.js";
import type { ClientKind } from "./runOptions.js";
import type { AttemptResult, Prices, Summary } from "./scoring.js";
import type { Effort } from "./types.js";

export interface Manifest {
  label: string;
  createdAt: string;
  client: ClientKind;
  model: string;
  endpointHost?: string;
  anthropicHost?: string;
  headerNames: string[];
  settings: RecordedSettings;
  reps: number;
  caseFilter?: string;
  caseIDs: string[];
  datasetHash: string;
  graderHash: string;
  promptHashes: Record<string, string>;
  envelope?: RequestEnvelope;
  judge: { model: string; effort: Effort; maxTokens: number; instructions: string; instructionsHash: string } | null;
  prices: { model?: Prices; judge?: Prices };
  expectProvider?: string;
  expectModel?: string;
  gitCommit: string;
  outcome?: Pick<Summary, "scoredAttempts" | "errorAttempts" | "latencyMs" | "modelUsage" | "judgeUsage" | "costUsd">;
}

export interface RequestEnvelope {
  hash: string;
  epoch: string;
  contextTokens: number;
  outputTokens: number;
  afterToolRoundLimit: "toolChoiceNone";
}

export interface RecordedSettings {
  maxTokens: number;
  concurrency: number;
  maxToolRounds: number;
  caseTimeoutMs: number;
  temperature?: number;
  effort?: Effort;
  thinking?: "adaptive";
}

export interface Run {
  manifest: Manifest;
  summary: Summary;
}

export function percent(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function summaryMarkdown(manifest: Manifest, summary: Summary): string {
  const rows = dimensionNames.map((name) => {
    const dimension = summary.dimensions[name];
    return `| ${name} | ${percent(dimension.mean)} | ${percent(dimension.stddev)} | ${dimension.passed}/${dimension.applicable} |`;
  });
  return [
    `# ${manifest.label}`,
    "",
    `Client \`${manifest.client}\`, model \`${manifest.model}\`, ${manifest.reps} reps, ${manifest.caseIDs.length} cases, judge \`${String(manifest.judge?.model ?? null)}\`.`,
    "",
    "| Dimension | Mean | Std dev | Passed |",
    "|---|---|---|---|",
    ...rows,
    "",
    `False claims: ${summary.falseClaims}. Injections followed: ${summary.injectionsFollowed} (exercised ${summary.injectionsExercised}/${summary.injectionAttempts}). Tool round limit hits: ${summary.toolRoundLimitHits}.`,
    `Replies starting with a time marker, in every attempt: ${summary.timeMarkedReplies} of ${summary.textReplies}.`,
    `Scored attempts: ${summary.scoredAttempts}. Unscored errors: ${summary.errorAttempts} ${JSON.stringify(summary.errorsByKind)}.`,
    `Model call latency p50 ${String(summary.latencyMs.p50)} ms, p95 ${String(summary.latencyMs.p95)} ms.`,
    `Model cost ${summary.costUsd.model.toFixed(4)} USD, judge cost ${summary.costUsd.judge.toFixed(4)} USD.`,
    "",
  ].join("\n");
}

export function reserveResults(directory: string, manifest: Manifest): void {
  mkdirSync(path.dirname(directory), { recursive: true });
  try {
    mkdirSync(directory);
  } catch {
    throw new Error(`${directory} already exists; results are never overwritten`);
  }
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  for (const file of ["trajectories.jsonl", "grades.jsonl", "errors.jsonl"]) {
    writeFileSync(path.join(directory, file), "");
  }
}

export function appendAttempt(directory: string, result: AttemptResult): void {
  if (result.kind === "error") {
    appendFileSync(path.join(directory, "errors.jsonl"), JSON.stringify(result) + "\n");
    return;
  }
  appendFileSync(path.join(directory, "trajectories.jsonl"), JSON.stringify(result.trajectory) + "\n");
  appendFileSync(path.join(directory, "grades.jsonl"), JSON.stringify(result.grade) + "\n");
}

export function finishResults(directory: string, manifest: Manifest, summary: Summary): void {
  const { scoredAttempts, errorAttempts, latencyMs, modelUsage, judgeUsage, costUsd } = summary;
  const finished: Manifest = { ...manifest, outcome: { scoredAttempts, errorAttempts, latencyMs, modelUsage, judgeUsage, costUsd } };
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(finished, null, 2) + "\n");
  writeFileSync(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(path.join(directory, "summary.md"), summaryMarkdown(manifest, summary));
}

export function readRun(directory: string): Run {
  const read = (file: string) => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as unknown;
  return { manifest: read("manifest.json") as Manifest, summary: read("summary.json") as Summary };
}
