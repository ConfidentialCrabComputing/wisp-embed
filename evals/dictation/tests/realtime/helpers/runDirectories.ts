import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { languages } from "../../../src/normalization.js";
import type { RealtimePreregistration } from "../../../src/realtime/preregistration.js";
import type { RealtimeRunError, RealtimeSample } from "../../../src/realtime/summary.js";
import type { RealtimeManifest } from "../../../src/realtime/verdict.js";
import { verification } from "./fakeRealtime.js";

export interface RunShape {
  rate?: number;
  ruRate?: number;
  endToDoneMs?: number;
  failures?: number;
  extraFailures?: number;
  dirty?: boolean;
  datasetHash?: string;
  latencySamples?: number;
  unrecorded?: number;
  latencyFailures?: number;
}

function jsonl(items: object[]): string {
  return items.map((item) => JSON.stringify(item)).join("\n") + "\n";
}

export function realtimeRun(rules: RealtimePreregistration, preregistrationHash: string, shape: RunShape = {}): string {
  const directory = mkdtempSync(path.join(tmpdir(), "realtime-run-"));
  const manifest: RealtimeManifest = {
    label: "voxtral-test", createdAt: "2026-12-14T00:00:00Z", model: rules.model, routerRepo: rules.routerRepo, verification, verifyMs: 800, chunkMs: rules.chunkMs, reps: rules.reps, latencyRuns: rules.latencyRuns,
    planned: 400, latencyClips: 2, baseDatasetHash: "base", extraDatasetHash: null, normalizationVersion: 1, preregistrationHash, harnessHash: "h", gitCommit: "c", gitDirty: shape.dirty ?? false,
    runtime: { node: "v24.24.0", openssl: "3.5.10", tinfoil: "2.1.0", ffmpeg: "ffmpeg 8" }, synthetic: true,
  };
  const sample = (overrides: Partial<RealtimeSample>): RealtimeSample => ({
    kind: "accuracy", clipID: "c", language: "en", container: "webm", index: 0, reference: "r", text: "t", normalizedReference: "r", normalizedHypothesis: "t",
    errors: 0, referenceLength: 100, errorRate: 0, hallucinated: false, sessionID: "s", startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:04.000Z", openMs: 600, connectMs: 650, firstDeltaMs: 1000, endToDoneMs: 500, wallMs: 4000, maxLagMs: 1, deltas: 3, usage: null, pcmSha256: "p", ...overrides,
  });
  const samples: RealtimeSample[] = [];
  for (let rep = 0; rep < rules.reps; rep += 1) {
    for (const language of languages) {
      let rate = shape.rate ?? 0.05;
      if (language === "ru" && shape.ruRate !== undefined) {
        rate = shape.ruRate;
      }
      if (language === "en" && rep < (shape.failures ?? 0)) {
        continue;
      }
      samples.push(sample({ clipID: `${language}-1`, language, index: rep, errors: Math.round(rate * 100) }));
    }
  }
  for (let run = 0; run < (shape.latencySamples ?? 2 * rules.latencyRuns); run += 1) {
    samples.push(sample({ kind: "latency", index: run, endToDoneMs: shape.endToDoneMs ?? 500 }));
  }
  const errors: RealtimeRunError[] = [
    ...Array.from({ length: shape.failures ?? 0 }, (_, index): RealtimeRunError => ({ clipID: "en-1", kind: "accuracy", index, errorKind: "timeout", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" })),
    ...Array.from({ length: shape.latencyFailures ?? 0 }, (_, index): RealtimeRunError => ({ clipID: "en-latency.webm", kind: "latency", index, errorKind: "timeout", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" })),
    ...Array.from({ length: shape.extraFailures ?? 0 }, (_, index): RealtimeRunError => ({ clipID: "vi-1", kind: "extra", index, errorKind: "timeout", message: "", sessionID: null, startedAt: "2026-12-14T00:00:00.000Z", endedAt: "2026-12-14T00:00:01.000Z" })),
  ];
  const planned = samples.length + errors.length + (shape.unrecorded ?? 0);
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ ...manifest, planned, baseDatasetHash: shape.datasetHash ?? "base" }));
  writeFileSync(path.join(directory, "samples.jsonl"), jsonl(samples));
  writeFileSync(path.join(directory, "errors.jsonl"), jsonl(errors));
  return directory;
}

export function whisperRun(rate = 0.08, model = "whisper", reps = 3, missing = 0): string {
  const directory = mkdtempSync(path.join(tmpdir(), "whisper-run-"));
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ label: "whisper-test", model, datasetHash: "base", reps, normalizationVersion: 1, synthetic: true }));
  const accuracy = Array.from({ length: reps }, (_, rep) => languages.map((language) => ({ kind: "accuracy", clipID: `${language}-1`, language, rep, errors: Math.round(rate * 100), referenceLength: 100 }))).flat();
  writeFileSync(path.join(directory, "samples.jsonl"), jsonl([...accuracy.slice(0, accuracy.length - missing), { kind: "warmup", clipID: "en-latency.webm", container: "webm", run: -1, latencyMs: 1500, text: "Please" }, { kind: "latency", clipID: "en-latency.webm", container: "webm", run: 0, latencyMs: 1000, text: "Please" }]));
  writeFileSync(path.join(directory, "errors.jsonl"), "");
  return directory;
}
