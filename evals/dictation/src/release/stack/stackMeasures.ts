import { percentile } from "../../scoring.js";
import type { PageMark, PageOutcome } from "./page.js";

export function wavFile(pcm: Buffer, sampleRate = 16_000): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export interface StartTimes {
  captureAt: number | null;
  putSentAt: number | null;
  acceptedAt: number | null;
  captureToAcceptMs: number | null;
  putToAcceptMs: number | null;
  fellBack: boolean;
  resultKind: string;
  confirmed: boolean | null;
  reason: string | null;
}

function firstAt(marks: PageMark[], what: string, detail?: string, after = -Infinity): number | null {
  return marks.find((mark) => mark.what === what && (detail === undefined || mark.detail === detail) && mark.at >= after)?.at ?? null;
}

function difference(later: number | null, earlier: number | null): number | null {
  if (later === null || earlier === null) {
    return null;
  }
  return Math.round(later - earlier);
}

/*
 * Reads one start from the page's marks: capture starts when the state
 * becomes recording, the start PUT is the first tunnel request after that,
 * and acceptance is the partial text appearing. The SDK starts its own
 * capture clock earlier, when PCM capture starts, so capture to acceptance
 * leaves out the setup before recording. A start with no acceptance fell
 * back to clip dictation.
 */
export function startTimes(outcome: PageOutcome): StartTimes {
  const captureAt = firstAt(outcome.marks, "state", "recording");
  const putSentAt = firstAt(outcome.marks, "request", "tunnel", captureAt ?? Infinity);
  const acceptedAt = firstAt(outcome.marks, "accepted");
  const result = outcome.result as { kind?: string; confirmed?: boolean; reason?: string } | undefined;
  return {
    captureAt,
    putSentAt,
    acceptedAt,
    captureToAcceptMs: difference(acceptedAt, captureAt),
    putToAcceptMs: difference(acceptedAt, putSentAt),
    fellBack: acceptedAt === null,
    resultKind: result?.kind ?? outcome.finalState,
    confirmed: result?.confirmed ?? null,
    reason: result?.reason ?? null,
  };
}

export interface ColdSettings {
  putToAcceptMaxMs: number;
  captureToAcceptMaxMs: number;
  maxFallbackRate: number;
}

/*
 * A planned start with no sample threw before it ended; it counts against
 * the fallback limit like a fallback to a clip. An accepted start over a
 * budget fails the run.
 */
export function summarizeStarts(samples: StartTimes[], planned: number, settings: ColdSettings) {
  const accepted = samples.filter((sample) => !sample.fellBack);
  const captureToAccept = accepted.flatMap((sample) => sample.captureToAcceptMs ?? []);
  const putToAccept = accepted.flatMap((sample) => sample.putToAcceptMs ?? []);
  const fallbacks = samples.filter((sample) => sample.fellBack).length;
  const failed = Math.max(0, planned - samples.length);
  let fallbackRate: number | null = null;
  if (planned > 0) {
    fallbackRate = (fallbacks + failed) / planned;
  }
  const overBudget = accepted.filter((sample) => sample.putToAcceptMs === null || sample.captureToAcceptMs === null || sample.putToAcceptMs > settings.putToAcceptMaxMs || sample.captureToAcceptMs > settings.captureToAcceptMaxMs).length;
  return {
    starts: samples.length,
    failed,
    fallbacks,
    fallbackRate,
    acceptedOverBudget: overBudget,
    captureToAccept: { p50: percentile(captureToAccept, 0.5), p95: percentile(captureToAccept, 0.95), max: percentile(captureToAccept, 1) },
    putToAccept: { p50: percentile(putToAccept, 0.5), p95: percentile(putToAccept, 0.95), max: percentile(putToAccept, 1) },
    unconfirmed: samples.filter((sample) => sample.confirmed === false).length,
    passes: fallbackRate !== null && fallbackRate <= settings.maxFallbackRate && overBudget === 0,
  };
}

export interface DurationRun {
  times: StartTimes;
  plannedMinutes: number;
  capturedMinutes: number | null;
  stoppedByEndUser: boolean;
}

/*
 * A full-stack duration run passes when the dictation stayed realtime, was
 * accepted within both budgets, captured the planned minutes until the End
 * User stopped it, and ended on a confirmed text.
 */
export function judgeDuration(run: DurationRun, settings: ColdSettings): { passes: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const { times } = run;
  if (times.fellBack) {
    reasons.push("fell back to a clip");
  }
  if (times.putToAcceptMs === null || times.captureToAcceptMs === null || times.putToAcceptMs > settings.putToAcceptMaxMs || times.captureToAcceptMs > settings.captureToAcceptMaxMs) {
    reasons.push(`accepted ${times.putToAcceptMs} ms after the PUT and ${times.captureToAcceptMs} ms after capture, over a budget`);
  }
  if (!run.stoppedByEndUser || run.capturedMinutes === null || run.capturedMinutes < run.plannedMinutes) {
    reasons.push(`captured ${run.capturedMinutes} of ${run.plannedMinutes} min before the end`);
  }
  if (times.resultKind !== "text" || times.confirmed !== true) {
    reasons.push(`result ${times.resultKind}, confirmed ${times.confirmed}`);
  }
  return { passes: reasons.length === 0, reasons };
}
