import { describe, expect, it } from "vitest";
import type { PageOutcome } from "../../src/release/stack/page.js";
import { judgeDuration, startTimes, summarizeStarts, wavFile } from "../../src/release/stack/stackMeasures.js";
import type { StartTimes } from "../../src/release/stack/stackMeasures.js";

function outcome(marks: PageOutcome["marks"], result: unknown = { kind: "text", text: "hi", confirmed: true }): PageOutcome {
  return { marks, partialChanges: 1, partialBytes: 2, lastPartialAt: null, result, finalState: "idle" };
}

const settings = { putToAcceptMaxMs: 3000, captureToAcceptMaxMs: 5000, maxFallbackRate: 0.1 };

describe("stack measures", () => {
  it("writes a 16 kHz mono PCM16 WAV header", () => {
    const wav = wavFile(Buffer.alloc(32_000));
    expect([wav.toString("ascii", 0, 4), wav.readUInt32LE(24), wav.readUInt16LE(22), wav.readUInt32LE(40), wav.length]).toEqual(["RIFF", 16_000, 1, 32_000, 32_044]);
  });

  it("reads capture, the start PUT and acceptance from the marks", () => {
    const accepted = startTimes(outcome([
      { at: 0, what: "start" },
      { at: 10, what: "request", detail: "tunnel" },
      { at: 100, what: "state", detail: "recording" },
      { at: 120, what: "request", detail: "tunnel" },
      { at: 900, what: "accepted" },
    ]));
    expect(accepted).toMatchObject({ captureToAcceptMs: 800, putToAcceptMs: 780, fellBack: false, resultKind: "text", confirmed: true });
    const clip = startTimes({ ...outcome([{ at: 100, what: "state", detail: "recording" }]), result: undefined });
    expect(clip).toMatchObject({ fellBack: true, putSentAt: null, captureToAcceptMs: null, resultKind: "idle", confirmed: null, reason: null });
  });

  it("summarizes fallbacks and budgets against the preregistration", () => {
    const fast = { captureAt: 0, putSentAt: 10, acceptedAt: 800, captureToAcceptMs: 800, putToAcceptMs: 790, fellBack: false, resultKind: "text", confirmed: true, reason: null };
    const slow = { ...fast, captureToAcceptMs: 5200, putToAcceptMs: 3100 };
    const fallback = { ...fast, acceptedAt: null, captureToAcceptMs: null, putToAcceptMs: null, fellBack: true, confirmed: false };
    const summary = summarizeStarts([fast, slow, fallback, fast, fast, fast, fast, fast, fast, fast], 10, settings);
    expect(summary).toMatchObject({ starts: 10, fallbacks: 1, fallbackRate: 0.1, acceptedOverBudget: 1, unconfirmed: 1, passes: false, captureToAccept: { p50: 800, max: 5200 } });
    expect(summarizeStarts([fast, fast, fallback, fast, fast, fast, fast, fast, fast, fast], 10, settings)).toMatchObject({ acceptedOverBudget: 0, fallbackRate: 0.1, passes: true });
    expect(summarizeStarts([], 0, settings)).toMatchObject({ fallbackRate: null, passes: false, putToAccept: { p50: null } });
  });

  it("judges a full-stack duration run on its mode, budgets, minutes and result", () => {
    const times: StartTimes = { captureAt: 0, putSentAt: 1, acceptedAt: 900, captureToAcceptMs: 900, putToAcceptMs: 899, fellBack: false, resultKind: "text", confirmed: true, reason: null };
    const run = { times, plannedMinutes: 10, capturedMinutes: 10, stoppedByEndUser: true };
    expect(judgeDuration(run, settings)).toEqual({ passes: true, reasons: [] });
    const failed = judgeDuration({ times: { ...times, fellBack: true, putToAcceptMs: null, confirmed: false }, plannedMinutes: 10, capturedMinutes: 4.5, stoppedByEndUser: false }, settings);
    expect(failed.passes).toBe(false);
    expect(failed.reasons).toEqual(["fell back to a clip", "accepted null ms after the PUT and 900 ms after capture, over a budget", "captured 4.5 of 10 min before the end", "result text, confirmed false"]);
  });

  it("counts an accepted start with no PUT as over budget", () => {
    const noPut: StartTimes = { captureAt: 0, putSentAt: null, acceptedAt: 900, captureToAcceptMs: 900, putToAcceptMs: null, fellBack: false, resultKind: "text", confirmed: true, reason: null };
    expect(summarizeStarts([noPut], 1, settings)).toMatchObject({ acceptedOverBudget: 1, passes: false });
  });

  it("counts a start that threw against the fallback limit", () => {
    const fast: StartTimes = { captureAt: 0, putSentAt: 1, acceptedAt: 900, captureToAcceptMs: 900, putToAcceptMs: 899, fellBack: false, resultKind: "text", confirmed: true, reason: null };
    const summary = summarizeStarts([fast, fast, fast, fast, fast], 30, settings);
    expect(summary).toMatchObject({ starts: 5, failed: 25, fallbacks: 0, passes: false });
    expect(summary.fallbackRate).toBeCloseTo(25 / 30);
  });
});
