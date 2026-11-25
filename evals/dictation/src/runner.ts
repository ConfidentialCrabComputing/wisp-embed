import { readFileSync } from "node:fs";
import path from "node:path";
import type { Clip, Manifest } from "./dataset.js";
import { scoreClip } from "./metrics.js";
import { normalize } from "./normalization.js";
import type { ClipScore } from "./metrics.js";
import { InfraError } from "./transcriptionClient.js";
import type { InfraErrorKind, Transcription, TranscriptionClient } from "./transcriptionClient.js";
import type { RunPlan } from "./scoring.js";

export interface AccuracySample extends ClipScore, Transcription {
  kind: "accuracy";
  clipID: string;
  language: Clip["language"];
  container: Clip["container"];
  rep: number;
  reference: string;
}

export interface LatencySample extends Transcription {
  kind: "latency" | "warmup" | "rejected";
  clipID: string;
  container: Clip["container"];
  codec: string;
  run: number;
  durationSeconds: number;
}

export interface RunError {
  clipID: string;
  phase: "accuracy" | "latency" | "warmup";
  index: number;
  errorKind: InfraErrorKind | "harness";
  message: string;
}

export interface RunOptions {
  manifest: Manifest;
  dataDirectory: string;
  client: TranscriptionClient;
  reps: number;
  latencyRuns: number;
  requestTimeoutMs: number;
  accuracyAttempts: number;
  onSample?: (sample: AccuracySample | LatencySample) => void;
  onError?: (error: RunError) => void;
}

export interface RunResult {
  accuracy: AccuracySample[];
  latency: LatencySample[];
  errors: RunError[];
}

function errorOf(clip: Clip, phase: RunError["phase"], index: number, error: unknown): RunError {
  if (error instanceof InfraError) {
    return { clipID: clip.clipID, phase, index, errorKind: error.kind, message: error.message };
  }
  return { clipID: clip.clipID, phase, index, errorKind: "harness", message: String(error) };
}

export async function runEvaluation(options: RunOptions): Promise<RunResult> {
  const result: RunResult = { accuracy: [], latency: [], errors: [] };
  const audioOf = (clip: Clip) => new Uint8Array(readFileSync(path.join(options.dataDirectory, clip.file)));
  const record = (failure: RunError) => {
    result.errors.push(failure);
    options.onError?.(failure);
  };
  const call = async (clip: Clip, phase: RunError["phase"], index: number): Promise<Transcription | undefined> => {
    let maxAttempts = 1;
    if (phase === "accuracy") {
      maxAttempts = options.accuracyAttempts;
    }
    try {
      return await options.client.transcribe(clip, audioOf(clip), AbortSignal.timeout(options.requestTimeoutMs), maxAttempts);
    } catch (error) {
      record(errorOf(clip, phase, index, error));
      return undefined;
    }
  };
  const latencyClipIDs = new Set(options.manifest.latencyClipIDs);
  for (let rep = 0; rep < options.reps; rep += 1) {
    for (const clip of options.manifest.clips.filter((candidate) => !latencyClipIDs.has(candidate.clipID))) {
      const transcription = await call(clip, "accuracy", rep);
      if (!transcription) {
        continue;
      }
      const sample: AccuracySample = {
        kind: "accuracy",
        clipID: clip.clipID,
        language: clip.language,
        container: clip.container,
        rep,
        reference: clip.reference,
        ...transcription,
        ...scoreClip(clip.reference, transcription.text, clip.language),
      };
      result.accuracy.push(sample);
      options.onSample?.(sample);
    }
  }
  for (const clip of options.manifest.clips.filter((candidate) => latencyClipIDs.has(candidate.clipID))) {
    for (let run = -1; run < options.latencyRuns; run += 1) {
      let kind: LatencySample["kind"] = "latency";
      if (run < 0) {
        kind = "warmup";
      }
      const transcription = await call(clip, kind, run);
      if (!transcription) {
        continue;
      }
      if (kind === "latency" && normalize(transcription.text, clip.language) === "") {
        kind = "rejected";
        record(errorOf(clip, "latency", run, new InfraError("emptyTranscript", "A latency sample returned no text")));
      }
      const sample: LatencySample = { ...transcription, kind, clipID: clip.clipID, container: clip.container, codec: clip.codec, run, durationSeconds: clip.durationSeconds };
      result.latency.push(sample);
      options.onSample?.(sample);
    }
  }
  return result;
}

export function planFor(manifest: Manifest, reps: number): RunPlan {
  const accuracyClipIDs = manifest.clips.map((clip) => clip.clipID).filter((clipID) => !manifest.latencyClipIDs.includes(clipID));
  return { reps, accuracyClipIDs };
}
