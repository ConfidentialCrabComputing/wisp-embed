import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { languages } from "../normalization.js";
import { pooledRate, spread } from "../scoring.js";
import type { RealtimePreregistration } from "./preregistration.js";
import { realtimeErrorSchema, realtimeSampleSchema, summarizeRealtime } from "./summary.js";
import type { RealtimeSummary } from "./summary.js";

export const realtimeManifestSchema = z.object({
  label: z.string(),
  createdAt: z.string(),
  model: z.string(),
  routerRepo: z.string(),
  verification: z.object({
    host: z.string(),
    steps: z.array(z.object({ layer: z.string(), status: z.string() })),
    configRepo: z.string(),
    codeTag: z.string().nullable(),
    codeDigest: z.string(),
    platform: z.string(),
    freshnessExpiresAt: z.string().nullable(),
    verifiedAt: z.string(),
    verifier: z.string(),
  }),
  verifyMs: z.number(),
  chunkMs: z.number(),
  reps: z.number().int().positive(),
  latencyRuns: z.number().int().positive(),
  planned: z.number().int().positive(),
  latencyClips: z.number().int().positive(),
  baseDatasetHash: z.string(),
  extraDatasetHash: z.string().nullable(),
  normalizationVersion: z.number().int(),
  preregistrationHash: z.string(),
  harnessHash: z.string(),
  gitCommit: z.string(),
  gitDirty: z.boolean(),
  runtime: z.object({ node: z.string(), openssl: z.string(), tinfoil: z.string(), ffmpeg: z.string() }),
  synthetic: z.boolean(),
});

const comparatorManifestSchema = z.object({ label: z.string(), model: z.string(), datasetHash: z.string(), reps: z.number().int().positive(), normalizationVersion: z.number().int(), synthetic: z.boolean() }).loose();

const kindSchema = z.looseObject({ kind: z.string() });

const comparatorSampleSchema = z.object({ kind: z.string(), clipID: z.string(), language: z.string(), rep: z.number().int(), errors: z.number().int(), referenceLength: z.number().int() }).loose();

export type RealtimeManifest = z.infer<typeof realtimeManifestSchema>;

export type Outcome = "invalid" | "stop" | "another spike" | "proceed to an opt-in implementation";

export interface LanguageCheck {
  language: string;
  realtime: number | null;
  comparator: number | null;
  passes: boolean;
}

export interface RealtimeVerdict {
  outcome: Outcome;
  reasons: string[];
  provisional: boolean;
  languages: LanguageCheck[];
  endToDoneP95: number | null;
  failures: number;
  summary: RealtimeSummary;
  files: Record<string, string>;
}

function lines<T>(file: string, schema: z.ZodType<T>): T[] {
  return readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => schema.parse(JSON.parse(line)));
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readJSON(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

/*
 * Decides phase 0B from raw files only: it recomputes the realtime figures
 * from samples.jsonl and errors.jsonl and the comparator's per-language
 * rates from its own samples.jsonl, and never trusts a summary. A run that
 * cannot be compared is "invalid"; a base language that fails accuracy is
 * "stop"; accuracy that passes with latency or reliability failing is
 * "another spike"; otherwise "proceed to an opt-in implementation". It can
 * never replace the default model, and a synthetic dataset marks it
 * provisional.
 */
export function decideRealtime(realtimeDirectory: string, comparatorDirectory: string, rules: RealtimePreregistration, preregistrationHash: string): RealtimeVerdict {
  const realtimeFiles = ["manifest.json", "samples.jsonl", "errors.jsonl"].map((file) => path.join(realtimeDirectory, file));
  const comparatorFiles = ["manifest.json", "samples.jsonl", "errors.jsonl"].map((file) => path.join(comparatorDirectory, file));
  const manifest = realtimeManifestSchema.parse(readJSON(path.join(realtimeDirectory, "manifest.json")));
  const comparator = comparatorManifestSchema.parse(readJSON(path.join(comparatorDirectory, "manifest.json")));
  const samples = lines(path.join(realtimeDirectory, "samples.jsonl"), realtimeSampleSchema);
  const errors = lines(path.join(realtimeDirectory, "errors.jsonl"), realtimeErrorSchema);
  const comparatorSamples = lines(path.join(comparatorDirectory, "samples.jsonl"), kindSchema).filter((line) => line.kind === "accuracy").map((line) => comparatorSampleSchema.parse(line));
  const summary = summarizeRealtime(samples, errors, manifest.reps, manifest.planned, rules.bands);
  const answered = new Set(samples.filter((sample) => sample.kind === "accuracy").map((sample) => `${sample.index}\0${sample.clipID}`));
  const comparatorRate = (language: string) => spread(Array.from({ length: comparator.reps }, (_, rep) => pooledRate(comparatorSamples.filter((sample) => sample.rep === rep && sample.language === language && answered.has(`${rep}\0${sample.clipID}`))))).mean;
  const reasons: string[] = [];
  const rows = [...samples, ...errors].filter((item) => item.kind !== "warmup");
  const rowKeys = new Set(rows.map((item) => `${item.kind}\0${item.index}\0${item.clipID}`));
  if (rowKeys.size !== rows.length) {
    reasons.push(`the realtime run recorded ${rows.length - rowKeys.size} sessions twice`);
  }
  if (rowKeys.size !== manifest.planned) {
    reasons.push(`the realtime run recorded ${rowKeys.size} of its ${manifest.planned} planned sessions`);
  }
  const accuracyClipIDs = new Set([...samples, ...errors, ...comparatorSamples].filter((item) => item.kind === "accuracy").map((item) => item.clipID));
  const comparatorCovered = new Set(comparatorSamples.filter((sample) => sample.rep < rules.reps && accuracyClipIDs.has(sample.clipID)).map((sample) => `${sample.rep}\0${sample.clipID}`));
  const comparatorExpected = accuracyClipIDs.size * rules.reps;
  if (comparator.reps !== rules.reps) {
    reasons.push(`the comparator run has ${comparator.reps} repetitions, not ${rules.reps}`);
  }
  if (comparatorCovered.size < comparatorExpected) {
    reasons.push(`the comparator run has ${comparatorCovered.size} of ${comparatorExpected} accuracy samples, so its rates are not comparable`);
  }
  const realtimeCovered = new Set(rows.filter((item) => item.kind === "accuracy" && item.index < rules.reps && accuracyClipIDs.has(item.clipID)).map((item) => `${item.index}\0${item.clipID}`));
  if (realtimeCovered.size < comparatorExpected) {
    reasons.push(`the realtime run has ${realtimeCovered.size} of ${comparatorExpected} accuracy sessions`);
  }
  if (comparator.model !== rules.comparator) {
    reasons.push(`the comparator run is ${comparator.model}, not ${rules.comparator}`);
  }
  if (comparator.datasetHash !== manifest.baseDatasetHash || comparator.normalizationVersion !== manifest.normalizationVersion) {
    reasons.push("the two runs used different base datasets or normalizations");
  }
  if (manifest.preregistrationHash !== preregistrationHash || manifest.model !== rules.model || manifest.reps !== rules.reps || manifest.latencyRuns !== rules.latencyRuns || manifest.chunkMs !== rules.chunkMs) {
    reasons.push("the realtime run was not made under this preregistration");
  }
  if (manifest.gitDirty) {
    reasons.push("the realtime run was made from uncommitted code");
  }
  const checks: LanguageCheck[] = languages.map((language) => {
    const realtime = summary.languages[language]?.mean ?? null;
    const other = comparatorRate(language);
    let ceiling = rules.maxErrorRate;
    if (language === "ru") {
      ceiling = rules.russianMaxRate;
    }
    const passes = realtime !== null && other !== null && realtime <= ceiling && realtime <= other + rules.maxGapVsComparator;
    return { language, realtime, comparator: other, passes };
  });
  const unmeasured = checks.filter((check) => check.realtime === null || check.comparator === null);
  if (unmeasured.length > 0) {
    reasons.push(`no result for ${unmeasured.map((check) => check.language).join(", ")}`);
  }
  const endToDoneP95 = summary.latency.endToDone.p95;
  const files = Object.fromEntries([...realtimeFiles.map((file) => [`realtime/${path.basename(file)}`, sha256(file)]), ...comparatorFiles.map((file) => [`comparator/${path.basename(file)}`, sha256(file)])]);
  const provisional = manifest.synthetic || comparator.synthetic;
  const verdict = (outcome: Outcome, why: string[]): RealtimeVerdict => ({ outcome, reasons: why, provisional, languages: checks, endToDoneP95, failures: summary.failures.count, summary, files });
  if (reasons.length > 0) {
    return verdict("invalid", reasons);
  }
  const failed = checks.filter((check) => !check.passes);
  if (failed.length > 0) {
    return verdict("stop", [`accuracy fails for ${failed.map((check) => check.language).join(", ")}`]);
  }
  const later: string[] = [];
  if (endToDoneP95 === null || endToDoneP95 > rules.endToDoneP95MaxMs) {
    later.push(`end of audio to done p95 is ${endToDoneP95} ms, over ${rules.endToDoneP95MaxMs} ms`);
  }
  if (summary.failures.count > rules.maxFailures) {
    later.push(`${summary.failures.count} failed sessions, over ${rules.maxFailures}`);
  }
  if (later.length > 0) {
    return verdict("another spike", later);
  }
  return verdict("proceed to an opt-in implementation", ["every base language passes accuracy, latency and reliability"]);
}
