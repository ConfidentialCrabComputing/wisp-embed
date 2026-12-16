import type { Manifest } from "../dataset.js";
import { languages, usesCharacters } from "../normalization.js";
import type { Clock } from "../realtime/pcm.js";
import { chunkBytes } from "../realtime/pcm.js";
import type { RealtimePreregistration } from "../realtime/preregistration.js";
import type { RealtimeErrorKind } from "../realtime/protocol.js";
import { runRealtime } from "../realtime/run.js";
import type { RealtimeRunError, RealtimeSample, RealtimeSummary } from "../realtime/summary.js";
import { summarizeRealtime } from "../realtime/summary.js";
import type { TinfoilConnection } from "../realtime/tinfoil.js";
import type { ReleasePreregistration } from "./preregistration.js";

export interface ChunkRunOptions {
  base: Manifest;
  baseDirectory: string;
  connection: TinfoilConnection;
  decode: (file: string) => Promise<Buffer>;
  classifyError: (error: unknown) => RealtimeErrorKind;
  preregistration: ReleasePreregistration;
  clock: Clock;
  onSample: (chunkMs: number, sample: RealtimeSample) => void;
  onError: (chunkMs: number, error: RealtimeRunError) => void;
}

export function padToChunk(pcm: Buffer, chunkMs: number): Buffer {
  const size = chunkBytes(chunkMs);
  const remainder = pcm.length % size;
  if (remainder === 0) {
    return pcm;
  }
  return Buffer.concat([pcm, Buffer.alloc(size - remainder)]);
}

export function spikeSettings(release: ReleasePreregistration, chunkMs: number): RealtimePreregistration {
  const { chunks } = release;
  return {
    version: 1,
    model: release.model,
    routerRepo: release.routerRepo,
    comparator: "voxtral-250",
    chunkMs,
    reps: chunks.reps,
    latencyRuns: chunks.latencyRuns,
    sessionMarginMs: chunks.sessionMarginMs,
    maxErrorRate: chunks.maxErrorRate,
    russianMaxRate: chunks.russianMaxRate,
    maxGapVsComparator: chunks.maxGapVs250,
    endToDoneP95MaxMs: chunks.endToDoneP95MaxMs,
    maxFailures: chunks.maxFailures,
    bands: { correctMax: 0.2, garbageMin: 0.5 },
    missingFinalIdleMs: 60_000,
  };
}

/*
 * Runs the spike's set once per chunk size, clip by clip, alternating which
 * size goes first, so both sizes meet the same router in the same minutes.
 * Each clip's PCM is padded with silence to a whole number of chunks, as the
 * SDK pads its last chunk.
 */
export async function runChunkComparison(options: ChunkRunOptions): Promise<Map<number, { samples: RealtimeSample[]; errors: RealtimeRunError[] }>> {
  const sizes = options.preregistration.chunks.chunkMs;
  const results = new Map(sizes.map((size) => [size, { samples: [] as RealtimeSample[], errors: [] as RealtimeRunError[] }]));
  const latencyIDs = new Set(options.base.latencyClipIDs);
  for (const [position, clip] of options.base.clips.entries()) {
    let order = [...sizes];
    if (position % 2 === 1) {
      order = order.reverse();
    }
    for (const chunkMs of order) {
      const single: Manifest = { ...options.base, clips: [clip], latencyClipIDs: options.base.latencyClipIDs.filter((clipID) => clipID === clip.clipID) };
      if (!latencyIDs.has(clip.clipID)) {
        single.latencyClipIDs = [];
      }
      const outcome = await runRealtime({
        base: single,
        baseDirectory: options.baseDirectory,
        connection: options.connection,
        decode: async (file) => padToChunk(await options.decode(file), chunkMs),
        classifyError: options.classifyError,
        preregistration: spikeSettings(options.preregistration, chunkMs),
        clock: options.clock,
        onSample: (sample) => options.onSample(chunkMs, sample),
        onError: (error) => options.onError(chunkMs, error),
      });
      results.get(chunkMs)?.samples.push(...outcome.samples);
      results.get(chunkMs)?.errors.push(...outcome.errors);
    }
  }
  return results;
}

export interface ChunkVerdict {
  chunkMs: number;
  passes: boolean;
  reasons: string[];
}

export function judgeChunks(release: ReleasePreregistration, summaries: Map<number, RealtimeSummary>, planned: number): ChunkVerdict {
  const [candidate, comparator] = release.chunks.chunkMs;
  const reasons: string[] = [];
  const mine = summaries.get(candidate ?? 0);
  const theirs = summaries.get(comparator ?? 0);
  if (!mine || !theirs) {
    return { chunkMs: candidate ?? 0, passes: false, reasons: ["missing run"] };
  }
  for (const language of languages) {
    const rate = mine.languages[language]?.mean;
    const other = theirs.languages[language]?.mean;
    let limit = release.chunks.maxErrorRate;
    if (language === "ru") {
      limit = release.chunks.russianMaxRate;
    }
    let metric = "WER";
    if (usesCharacters(language)) {
      metric = "CER";
    }
    if (rate === null || rate === undefined) {
      reasons.push(`${language}: no ${metric}`);
      continue;
    }
    if (rate > limit) {
      reasons.push(`${language}: ${metric} ${(rate * 100).toFixed(1)}% above ${(limit * 100).toFixed(0)}%`);
    }
    if (other === null || other === undefined) {
      reasons.push(`${language}: no ${metric} at ${comparator} ms`);
      continue;
    }
    if (rate - other > release.chunks.maxGapVs250) {
      reasons.push(`${language}: ${((rate - other) * 100).toFixed(1)} points above ${comparator} ms`);
    }
  }
  const p95 = mine.latency.endToDone.p95;
  if (p95 === null || p95 > release.chunks.endToDoneP95MaxMs) {
    reasons.push(`end to done p95 ${p95} ms above ${release.chunks.endToDoneP95MaxMs} ms`);
  }
  if (mine.failures.count > release.chunks.maxFailures) {
    reasons.push(`${mine.failures.count} failures of ${planned}`);
  }
  if (theirs.failures.count > release.chunks.maxFailures) {
    reasons.push(`${theirs.failures.count} failures of ${planned} at ${comparator} ms`);
  }
  return { chunkMs: candidate ?? 0, passes: reasons.length === 0, reasons };
}

export function summarizeChunks(release: ReleasePreregistration, base: Manifest, runs: Map<number, { samples: RealtimeSample[]; errors: RealtimeRunError[] }>): { summaries: Map<number, RealtimeSummary>; planned: number; verdict: ChunkVerdict } {
  const planned = (base.clips.length - base.latencyClipIDs.length) * release.chunks.reps + base.latencyClipIDs.length * release.chunks.latencyRuns;
  const summaries = new Map([...runs].map(([chunkMs, run]) => [chunkMs, summarizeRealtime(run.samples, run.errors, release.chunks.reps, planned, { correctMax: 0.2, garbageMin: 0.5 })]));
  return { summaries, planned, verdict: judgeChunks(release, summaries, planned) };
}
