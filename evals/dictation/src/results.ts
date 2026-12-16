import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { languages } from "./normalization.js";
import type { RealtimeRunError, RealtimeSample } from "./realtime/summary.js";
import type { RealtimeManifest } from "./realtime/verdict.js";
import type { AccuracySample, LatencySample, RunError } from "./runner.js";
import { summarySchema } from "./summary.js";
import type { Summary } from "./summary.js";

const runManifestSchema = z.strictObject({
  label: z.string(),
  createdAt: z.string(),
  client: z.enum(["proxy", "oracle", "null"]),
  model: z.string().min(1),
  endpoint: z.string().optional(),
  headerNames: z.array(z.string()),
  location: z.string().min(1),
  routeVersion: z.string().min(1),
  timeoutMs: z.number().int().positive(),
  accuracyAttempts: z.number().int().positive(),
  reps: z.number().int().positive(),
  latencyRuns: z.number().int().positive(),
  datasetHash: z.string().min(1),
  normalizationVersion: z.number().int().positive(),
  preregistrationHash: z.string().min(1),
  synthetic: z.boolean(),
  gitCommit: z.string(),
  harnessHash: z.string().min(1),
});

export type RunManifest = z.infer<typeof runManifestSchema>;

export interface Run {
  manifest: RunManifest;
  summary: Summary;
}

function percent(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `${(value * 100).toFixed(1)}%`;
}

export function milliseconds(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "n/a";
  }
  return `${Math.round(value)} ms`;
}

export function summaryMarkdown(manifest: RunManifest, summary: Summary): string {
  const rows = languages.map((language) => {
    const entry = summary.languages[language];
    return `| ${language} | ${entry.metric.toUpperCase()} | ${percent(entry.mean)} | ${percent(entry.stddev)} | ${entry.samples} |`;
  });
  const latency = Object.entries(summary.latency).map(([container, entry]) => `| ${container} | ${entry.codec} | ${entry.clipSeconds} s | ${milliseconds(entry.p50)} | ${milliseconds(entry.p95)} | ${entry.samples} |`);
  let syntheticNote = "";
  if (manifest.synthetic) {
    syntheticNote = "Synthetic clips: this run is a pipeline check, not a model verdict.";
  }
  return [
    `# ${manifest.label}`,
    "",
    `Model \`${manifest.model}\` via \`${manifest.client}\`, served by ${summary.providers.join(", ")} ${summary.upstreamModels.join(", ")}, ${manifest.reps} reps, run from ${manifest.location} on ${manifest.createdAt}. ${syntheticNote}`,
    "",
    "| Language | Metric | Mean | Std dev | Samples |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    `Overall WER (space-delimited languages): ${percent(summary.overallWer.mean)}. Hallucinations on silence/noise: ${summary.hallucinations.count}/${summary.hallucinations.samples}.`,
    "",
    "| Container | Codec | Clip | p50 | p95 | Samples |",
    "|---|---|---|---|---|---|",
    ...latency,
    "",
    `Unscored errors: ${summary.errors.count} ${JSON.stringify(summary.errors.byKind)}. Billed ${summary.totals.seconds} s, ${summary.totals.cost.toFixed(4)} USD.`,
    "",
  ].join("\n");
}

export function reserveResults(directory: string, manifest: RunManifest | RealtimeManifest): void {
  mkdirSync(path.dirname(directory), { recursive: true });
  try {
    mkdirSync(directory);
  } catch {
    throw new Error(`${directory} already exists; results are never overwritten`);
  }
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(path.join(directory, "samples.jsonl"), "");
  writeFileSync(path.join(directory, "errors.jsonl"), "");
}

export function appendSample(directory: string, sample: AccuracySample | LatencySample | RealtimeSample): void {
  appendFileSync(path.join(directory, "samples.jsonl"), JSON.stringify(sample) + "\n");
}

export function appendError(directory: string, error: RunError | RealtimeRunError): void {
  appendFileSync(path.join(directory, "errors.jsonl"), JSON.stringify(error) + "\n");
}

export function finishResults(directory: string, manifest: RunManifest, summary: Summary): void {
  writeFileSync(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(path.join(directory, "summary.md"), summaryMarkdown(manifest, summary));
}

export function readRun(directory: string): Run {
  const read = (file: string) => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as unknown;
  return { manifest: runManifestSchema.parse(read("manifest.json")), summary: summarySchema.parse(read("summary.json")) };
}
