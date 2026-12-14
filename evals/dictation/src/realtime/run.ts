import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Manifest } from "../dataset.js";
import { scoreClip } from "../metrics.js";
import type { ExtraManifest } from "./extraDataset.js";
import type { Clock } from "./pcm.js";
import { pacedChunks, pcmBytesPerSecond, pcmChunks } from "./pcm.js";
import type { RealtimePreregistration } from "./preregistration.js";
import { RealtimeError, roundedOrNull, runSession, withDeadline } from "./protocol.js";
import type { RealtimeErrorKind } from "./protocol.js";
import type { RealtimeRunError, RealtimeSample } from "./summary.js";
import type { TinfoilConnection } from "./tinfoil.js";

export interface PlannedClip {
  clipID: string;
  language: string;
  container: string;
  file: string;
  reference: string;
}

export interface RealtimeRunOptions {
  base: Manifest;
  baseDirectory: string;
  extra?: { manifest: ExtraManifest; directory: string };
  connection: TinfoilConnection;
  decode: (file: string) => Promise<Buffer>;
  classifyError: (error: unknown) => RealtimeErrorKind;
  preregistration: RealtimePreregistration;
  clock: Clock;
  onSample: (sample: RealtimeSample) => void;
  onError: (error: RealtimeRunError) => void;
}

export function extraDatasetHash(manifest: ExtraManifest, directory: string): string {
  const hash = createHash("sha256").update(JSON.stringify(manifest));
  for (const clip of [...manifest.clips].sort((left, right) => left.clipID.localeCompare(right.clipID))) {
    hash.update(clip.file).update(readFileSync(path.join(directory, clip.file)));
  }
  return hash.digest("hex");
}

export function plannedSessions(base: Manifest, extra: ExtraManifest | undefined, preregistration: RealtimePreregistration): number {
  const accuracyClips = base.clips.length - base.latencyClipIDs.length + (extra?.clips.length ?? 0);
  return accuracyClips * preregistration.reps + base.latencyClipIDs.length * preregistration.latencyRuns;
}

/*
 * Runs phase 0B: every base clip that is not a latency clip, and every
 * out-of-coverage clip, once per repetition; then each latency clip once as
 * a warm-up and latencyRuns times. Each sample is its own realtime session,
 * fed in real time from PCM decoded once per clip, with no retry: a failed
 * session is an error, reported and left out of the rates.
 */
export async function runRealtime(options: RealtimeRunOptions): Promise<{ samples: RealtimeSample[]; errors: RealtimeRunError[] }> {
  const { preregistration, clock } = options;
  const samples: RealtimeSample[] = [];
  const errors: RealtimeRunError[] = [];
  const pcmCache = new Map<string, { pcm: Buffer; sha256: string }>();
  const pcmOf = async (clip: PlannedClip) => {
    let entry = pcmCache.get(clip.file);
    if (!entry) {
      const pcm = await options.decode(clip.file);
      entry = { pcm, sha256: createHash("sha256").update(pcm).digest("hex") };
      pcmCache.set(clip.file, entry);
    }
    return entry;
  };
  const measure = async (clip: PlannedClip, kind: RealtimeSample["kind"], index: number) => {
    let startedAt = new Date().toISOString();
    try {
      const { pcm, sha256 } = await pcmOf(clip);
      const stats = { maxLagMs: 0 };
      startedAt = new Date().toISOString();
      const opened = await withDeadline(options.connection.open(), preregistration.sessionMarginMs, `The realtime socket did not open within ${preregistration.sessionMarginMs} ms`);
      const result = await runSession(opened.socket, pacedChunks(pcmChunks(pcm, preregistration.chunkMs), preregistration.chunkMs, clock, stats), {
        model: preregistration.model,
        timeoutMs: (pcm.length / pcmBytesPerSecond) * 1000 + preregistration.sessionMarginMs,
        now: clock.now,
        startedAt: opened.invokedAt,
        classifyError: options.classifyError,
      });
      const sample: RealtimeSample = {
        kind,
        clipID: clip.clipID,
        language: clip.language,
        container: clip.container,
        index,
        reference: clip.reference,
        text: result.text,
        ...scoreClip(clip.reference, result.text, clip.language),
        sessionID: result.sessionID,
        startedAt,
        endedAt: new Date().toISOString(),
        openMs: Math.round((await opened.openedAt) - opened.invokedAt),
        connectMs: Math.round(result.connectMs),
        firstDeltaMs: roundedOrNull(result.firstDeltaMs),
        endToDoneMs: Math.round(result.endToDoneMs),
        wallMs: Math.round(result.wallMs),
        maxLagMs: Math.round(stats.maxLagMs),
        deltas: result.deltas,
        usage: result.usage,
        pcmSha256: sha256,
      };
      samples.push(sample);
      options.onSample(sample);
    } catch (error) {
      let errorKind = "harness";
      let sessionID: string | null = null;
      if (error instanceof RealtimeError) {
        errorKind = error.kind;
        sessionID = error.sessionID;
      }
      const failure: RealtimeRunError = { clipID: clip.clipID, kind, index, errorKind, message: String(error).slice(0, 300), sessionID, startedAt, endedAt: new Date().toISOString() };
      errors.push(failure);
      options.onError(failure);
    }
  };
  const latencyIDs = new Set(options.base.latencyClipIDs);
  const baseClips: PlannedClip[] = options.base.clips.map((clip) => ({ ...clip, file: path.join(options.baseDirectory, clip.file) }));
  const extraClips: PlannedClip[] = (options.extra?.manifest.clips ?? []).map((clip) => ({ ...clip, container: "wav", file: path.join(options.extra?.directory ?? "", clip.file) }));
  for (let rep = 0; rep < preregistration.reps; rep += 1) {
    for (const clip of baseClips.filter((candidate) => !latencyIDs.has(candidate.clipID))) {
      await measure(clip, "accuracy", rep);
    }
    for (const clip of extraClips) {
      await measure(clip, "extra", rep);
    }
  }
  for (const clip of baseClips.filter((candidate) => latencyIDs.has(candidate.clipID))) {
    for (let run = -1; run < preregistration.latencyRuns; run += 1) {
      let kind: RealtimeSample["kind"] = "latency";
      if (run < 0) {
        kind = "warmup";
      }
      await measure(clip, kind, run);
    }
  }
  return { samples, errors };
}
