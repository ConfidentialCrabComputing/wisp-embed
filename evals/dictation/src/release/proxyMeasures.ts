import { scoreClip } from "../metrics.js";
import { units, usesCharacters } from "../normalization.js";
import type { Clock } from "../realtime/pcm.js";
import { chunkBytes, pcmBytesPerSecond } from "../realtime/pcm.js";
import { alignErrors, windowRates } from "./alignment.js";
import type { LongFixture } from "./longFixture.js";
import { windowBoundaries } from "./longFixture.js";
import { burst, pacedStream, paddedChunks } from "./pacing.js";
import type { ReleasePreregistration } from "./preregistration.js";
import type { ProxyStreamResult, ProxyTarget, StreamTimings } from "./proxyStream.js";
import { streamToProxy } from "./proxyStream.js";

export const releaseChunkMs = 200;

export interface StreamSummary {
  outcome: ProxyStreamResult["outcome"];
  deltas: number;
  timings: StreamTimings;
  headersBeforeRequestEnd: boolean;
  firstDeltaBeforeRequestEnd: boolean;
  endToFinalMs: number | null;
  maxLagMs: number;
}

export interface LongSample extends StreamSummary {
  language: string;
  attempt: number;
  fixtureSha256: string;
  durationMs: number;
  referenceBytes: number;
  textBytes: number;
  metric: string;
  errorRate: number | null;
  errors: number;
  referenceLength: number;
  windows: ReturnType<typeof windowRates>;
}

function before(value: number | null, limit: number | null): boolean {
  return value !== null && limit !== null && value < limit;
}

export function summarizeStream(result: ProxyStreamResult, maxLagMs: number): StreamSummary {
  let endToFinalMs: number | null = null;
  if (result.timings.finalLineAt !== null && result.timings.requestEndAt !== null) {
    endToFinalMs = Math.round(result.timings.finalLineAt - result.timings.requestEndAt);
  }
  return {
    outcome: result.outcome,
    deltas: result.deltas.length,
    timings: result.timings,
    headersBeforeRequestEnd: before(result.timings.headersAt, result.timings.requestEndAt),
    firstDeltaBeforeRequestEnd: before(result.timings.firstDeltaAt, result.timings.requestEndAt),
    endToFinalMs,
    maxLagMs: Math.round(maxLagMs),
  };
}

function finalText(result: ProxyStreamResult): string {
  if (result.outcome.kind === "done") {
    return result.outcome.text;
  }
  return result.text;
}

export function retriable(result: ProxyStreamResult): boolean {
  return result.outcome.kind === "status" && result.deltas.length === 0 && [502, 503, 504].includes(result.outcome.status);
}

export function scoreLong(fixture: LongFixture, text: string, windowMs: number): Pick<LongSample, "metric" | "errorRate" | "errors" | "referenceLength" | "windows"> {
  const hypothesis = units(scoreClip(fixture.reference, text, fixture.language).normalizedHypothesis, fixture.language);
  const aligned = alignErrors(fixture.referenceUnits, hypothesis);
  let metric = "wer";
  if (usesCharacters(fixture.language)) {
    metric = "cer";
  }
  let errorRate: number | null = null;
  if (fixture.referenceUnits.length > 0) {
    errorRate = aligned.total / fixture.referenceUnits.length;
  }
  return { metric, errorRate, errors: aligned.total, referenceLength: fixture.referenceUnits.length, windows: windowRates(aligned.errors, fixture.referenceUnits.length, windowBoundaries(fixture.parts, windowMs)) };
}

/*
 * Applies the preregistered limits of long dictations to each sample: a done
 * outcome, the whole text and every window under the language's limit, at
 * most the allowed gap above the short clips of the same language, and the
 * final line in time after the end of the audio.
 */
export function judgeLong(samples: LongSample[], settings: ReleasePreregistration["long"], shortRates: Map<string, number>): { passes: boolean; reasons: string[] } {
  const reasons: string[] = [];
  for (const sample of samples) {
    const name = `${sample.language}: ${sample.metric.toUpperCase()}`;
    let limit = settings.maxErrorRate;
    if (sample.language === "ru") {
      limit = settings.russianMaxRate;
    }
    if (sample.outcome.kind !== "done") {
      reasons.push(`${sample.language}: outcome ${sample.outcome.kind}`);
    }
    if (sample.errorRate === null || sample.errorRate > limit) {
      reasons.push(`${name} ${sample.errorRate} above ${limit}`);
    }
    const worst = Math.max(...sample.windows.map((window) => window.errorRate ?? 0));
    if (worst > limit) {
      reasons.push(`${name} ${worst} in a window, above ${limit}`);
    }
    const short = shortRates.get(sample.language);
    if (short === undefined) {
      reasons.push(`${sample.language}: no short-clip rate to compare`);
    }
    if (short !== undefined && sample.errorRate !== null && sample.errorRate - short > settings.maxGapVsShortClips) {
      reasons.push(`${name} ${sample.errorRate} more than ${settings.maxGapVsShortClips} above the short clips (${short})`);
    }
    if (sample.endToFinalMs === null || sample.endToFinalMs > settings.endToDoneMaxMs) {
      reasons.push(`${sample.language}: final line ${sample.endToFinalMs} ms after the end, above ${settings.endToDoneMaxMs} ms`);
    }
  }
  return { passes: samples.length > 0 && reasons.length === 0, reasons };
}

/*
 * Streams one long fixture through wisp-proxy in real time, in 200 ms chunks
 * padded like the SDK's, and scores the final text globally and per window.
 * A failure before the socket opened (502, 503 or 504 with no delta) is
 * tried again up to the preregistered count; any other failure is a sample.
 */
export async function measureLong(target: ProxyTarget, fixture: LongFixture, preregistration: ReleasePreregistration, clock: Clock): Promise<LongSample> {
  const chunks = paddedChunks(fixture.pcm, releaseChunkMs);
  let attempt = 0;
  for (;;) {
    const stats = { maxLagMs: 0 };
    const result = await streamToProxy(target, pacedStream(chunks.length, releaseChunkMs, (index) => chunks[index] ?? Buffer.alloc(chunkBytes(releaseChunkMs)), clock, stats), clock.now);
    if (retriable(result) && attempt < preregistration.long.retryBeforeSocket) {
      attempt += 1;
      continue;
    }
    const text = finalText(result);
    return {
      language: fixture.language,
      attempt,
      fixtureSha256: fixture.sha256,
      durationMs: Math.round(fixture.durationMs),
      referenceBytes: fixture.referenceBytes,
      textBytes: Buffer.byteLength(text, "utf8"),
      ...scoreLong(fixture, text, preregistration.long.windowMs),
      ...summarizeStream(result, stats.maxLagMs),
    };
  }
}

export interface PauseSample extends StreamSummary {
  pauseMs: number;
  text: string;
}

export async function measurePause(target: ProxyTarget, speech: Buffer, pauseMs: number, clock: Clock): Promise<PauseSample> {
  const chunks = paddedChunks(speech, releaseChunkMs);
  const half = Math.floor(chunks.length / 2);
  const stats = { maxLagMs: 0 };
  const result = await streamToProxy(target, pacedStream(chunks.length, releaseChunkMs, (index) => chunks[index] ?? Buffer.alloc(chunkBytes(releaseChunkMs)), clock, stats, { afterIndex: half, ms: pauseMs }), clock.now);
  return { pauseMs, text: finalText(result), ...summarizeStream(result, stats.maxLagMs) };
}

export interface BurstSample extends StreamSummary {
  durationMs: number;
  text: string;
}

export async function measureBurst(target: ProxyTarget, speech: Buffer, clock: Clock): Promise<BurstSample> {
  const result = await streamToProxy(target, burst(paddedChunks(speech, releaseChunkMs)), clock.now);
  return { durationMs: Math.round((speech.length / pcmBytesPerSecond) * 1000), text: finalText(result), ...summarizeStream(result, 0) };
}

export interface SoakSample extends StreamSummary {
  plannedMinutes: number;
  sentMinutes: number;
  textBytes: number;
  lastDeltaAt: number | null;
}

/*
 * Holds one paced stream for the planned minutes: silence, with one clip
 * spoken every speechEverySeconds, so the Embed idle rule (20 s of audio
 * without new text) would never end it. Chunks are built when due, so two
 * hours of audio never sit in memory.
 */
export async function measureSoak(target: ProxyTarget, clips: Buffer[], minutes: number, speechEverySeconds: number, clock: Clock): Promise<SoakSample> {
  const size = chunkBytes(releaseChunkMs);
  const count = Math.round((minutes * 60_000) / releaseChunkMs);
  const period = Math.round((speechEverySeconds * 1000) / releaseChunkMs);
  const silence = Buffer.alloc(size);
  const clipChunks = clips.map((clip) => paddedChunks(clip, releaseChunkMs));
  const chunkAt = (index: number) => {
    const clip = clipChunks[Math.floor(index / period) % clipChunks.length] ?? [];
    return clip[index % period] ?? silence;
  };
  const stats = { maxLagMs: 0 };
  let sent = 0;
  const counted = async function* () {
    for await (const chunk of pacedStream(count, releaseChunkMs, chunkAt, clock, stats)) {
      sent += 1;
      yield chunk;
    }
  };
  const result = await streamToProxy(target, counted(), clock.now);
  const text = finalText(result);
  return {
    plannedMinutes: minutes,
    sentMinutes: Math.round(((sent * releaseChunkMs) / 60_000) * 100) / 100,
    textBytes: Buffer.byteLength(text, "utf8"),
    lastDeltaAt: result.deltas.at(-1)?.at ?? null,
    ...summarizeStream(result, stats.maxLagMs),
  };
}
