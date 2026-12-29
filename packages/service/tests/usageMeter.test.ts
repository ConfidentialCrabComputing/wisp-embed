import { describe, expect, it } from "vitest";
import { exceedsAssistantBudget, limitHit } from "../src/turnLimits.js";
import { createMeter, meteredUsage, reportedUsage } from "../src/usageMeter.js";

describe("the usage a provider reports", () => {
  it("is read under each name cached input goes by, cached input clamped to the input", () => {
    expect(reportedUsage({ prompt_tokens: 100, completion_tokens: 20 })).toEqual({ inputTokens: 100, cachedInputTokens: 0, outputTokens: 20 });
    expect(reportedUsage({ prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 } })).toEqual({ inputTokens: 100, cachedInputTokens: 60, outputTokens: 20 });
    expect(reportedUsage({ prompt_tokens: 100, completion_tokens: 20, cached_tokens: 30 })).toMatchObject({ cachedInputTokens: 30 });
    expect(reportedUsage({ prompt_tokens: 100, completion_tokens: 20, cache_read_input_tokens: 500 })).toMatchObject({ cachedInputTokens: 100 });
  });

  it("is no report at all when a count is missing, negative, infinite or implausible, and fractions are truncated", () => {
    for (const raw of [undefined, null, "usage", {}, { prompt_tokens: 1 }, { prompt_tokens: -1, completion_tokens: 1 }, { prompt_tokens: Infinity, completion_tokens: 1 }, { prompt_tokens: 1, completion_tokens: 1e12 }, { prompt_tokens: "1", completion_tokens: 1 }]) {
      expect(reportedUsage(raw)).toBeUndefined();
    }
    expect(reportedUsage({ prompt_tokens: 10.9, completion_tokens: 2.2 })).toEqual({ inputTokens: 10, cachedInputTokens: 0, outputTokens: 2 });
  });
});

describe("what a model call used", () => {
  it("is nothing for a call that never started, the report when there is one, and otherwise a flagged estimate", () => {
    const meter = createMeter();
    expect(meteredUsage(meter, 500)).toBeUndefined();
    meter.started = true;
    meter.outputBytes = 31;
    expect(meteredUsage(meter, 500)).toEqual({ inputTokens: 500, cachedInputTokens: 0, outputTokens: 11, estimated: true });
    meter.reasoningBytes = 30;
    expect(meteredUsage(meter, 500)).toMatchObject({ outputTokens: 21, estimated: true });
    meter.outputBudget = 16;
    expect(meteredUsage(meter, 500)).toMatchObject({ outputTokens: 16, estimated: true });
    meter.outputBudget = 4;
    expect(meteredUsage(meter, 500)).toMatchObject({ outputTokens: 11, estimated: true });
    meter.reported = { inputTokens: 480, cachedInputTokens: 100, outputTokens: 9 };
    expect(meteredUsage(meter, 500)).toEqual({ inputTokens: 480, cachedInputTokens: 100, outputTokens: 9, estimated: false });
  });
});

describe("a Turn's limits", () => {
  const windows = { organizationLimit: 1_000, organizationUsed: 0, monthEnd: "2026-12-01T00:00:00.000Z", usageGroupLimit: null, usageGroupUsed: 0, endUserUsed: 0, assistantDayUsed: 0, assistantMonthUsed: 0, assistantHolds: [], dayEnd: "2026-11-20T00:00:00.000Z", liveTurns: { endUser: 0, assistantTurnIDs: [] }, concurrencyRetryAt: "2026-11-19T12:00:05.000Z" };
  const limits = { tokensPerEndUserPerDay: 100, concurrentTurnsPerEndUser: 1 };
  const turnIDs = (count: number) => Array.from({ length: count }, (_, index) => `turn-${index}`);

  it("close a window already at its limit, the Organization's month first, then the usage group's month, then the End User's day, then their open Turns", () => {
    expect(limitHit(windows, limits, 0)).toBeUndefined();
    expect(limitHit({ ...windows, organizationUsed: 999, usageGroupLimit: 500, usageGroupUsed: 499, endUserUsed: 99 }, limits, 0)).toBeUndefined();
    expect(limitHit({ ...windows, organizationUsed: 1_000, usageGroupLimit: 500, usageGroupUsed: 500, endUserUsed: 100, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(1) } }, limits, 0)).toEqual({ scope: "organizationMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupLimit: 500, usageGroupUsed: 500, endUserUsed: 100, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(1) } }, limits, 0)).toEqual({ scope: "usageGroupMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupLimit: 0 }, limits, 0)).toEqual({ scope: "usageGroupMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupUsed: 10_000 }, limits, 0)).toBeUndefined();
    expect(limitHit({ ...windows, endUserUsed: 100, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(1) } }, limits, 0)).toEqual({ scope: "endUserDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(limitHit({ ...windows, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(1) } }, limits, 0)).toEqual({ scope: "concurrentTurns", retryAt: "2026-11-19T12:00:05.000Z" });
  });

  it("leave an Assistant without caps to the limits above, whatever its whole usage and the Turn's hold", () => {
    expect(limitHit({ ...windows, assistantDayUsed: 10_000, assistantMonthUsed: 10_000, liveTurns: { endUser: 0, assistantTurnIDs: turnIDs(50) } }, limits, 900)).toBeUndefined();
  });

  it("refuse a Turn whose hold does not fit what the Assistant's caps leave, and admit one that fits exactly", () => {
    const capped = { ...limits, tokensPerDay: 300, tokensPerMonth: 500 };
    expect(limitHit({ ...windows, assistantDayUsed: 200, assistantMonthUsed: 200 }, capped, 100)).toBeUndefined();
    expect(limitHit({ ...windows, assistantDayUsed: 200, assistantMonthUsed: 200 }, capped, 101)).toEqual({ scope: "assistantDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(limitHit({ ...windows, assistantDayUsed: 200, assistantMonthUsed: 450 }, capped, 51)).toEqual({ scope: "assistantMonth", retryAt: "2026-12-01T00:00:00.000Z" });
  });

  it("refuse a Turn whose own hold passes a cap as exceeding the Assistant's budget, with no retry, after the Organization's month", () => {
    const capped = { ...limits, tokensPerDay: 300, tokensPerMonth: 500 };
    expect(limitHit(windows, capped, 300)).toBeUndefined();
    expect(limitHit(windows, capped, 301)).toBe(exceedsAssistantBudget);
    expect(limitHit(windows, { ...limits, tokensPerMonth: 500 }, 501)).toBe(exceedsAssistantBudget);
    expect(limitHit({ ...windows, organizationUsed: 1_000 }, capped, 301)).toMatchObject({ scope: "organizationMonth" });
    expect(limitHit({ ...windows, assistantDayUsed: 300, assistantMonthUsed: 300 }, capped, 301)).toBe(exceedsAssistantBudget);
  });

  it("retry a capped Turn once the holds free enough: soon for Turns running here, at expiry for title holds and holds left by a restart, else at the window's end", () => {
    const capped = { ...limits, tokensPerDay: 300, tokensPerMonth: 500 };
    const full = { ...windows, assistantDayUsed: 250, assistantMonthUsed: 250 };
    const running = { turnID: "running", tokens: 150, expiresAt: "2026-11-19T12:06:00.000Z" };
    const title = { turnID: "title", tokens: 100, expiresAt: "2026-11-19T12:01:00.000Z" };
    const leftByRestart = { turnID: "left", tokens: 100, expiresAt: "2026-11-19T12:06:00.000Z" };
    expect(limitHit({ ...full, assistantHolds: [running], liveTurns: { endUser: 0, assistantTurnIDs: ["running"] } }, capped, 200)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:00:05.000Z" });
    expect(limitHit({ ...full, assistantHolds: [title, leftByRestart] }, capped, 200)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:06:00.000Z" });
    expect(limitHit({ ...full, assistantHolds: [title, leftByRestart] }, capped, 100)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:01:00.000Z" });
    expect(limitHit({ ...full, assistantHolds: [{ ...title, expiresAt: "2026-11-19T12:00:01.000Z" }] }, capped, 100)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:00:05.000Z" });
    expect(limitHit({ ...full, assistantHolds: [{ ...running, tokens: 50 }, title], liveTurns: { endUser: 0, assistantTurnIDs: ["running"] } }, capped, 150)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:01:00.000Z" });
    expect(limitHit({ ...full, assistantHolds: [{ ...running, tokens: 60 }, { ...leftByRestart, tokens: 40, expiresAt: "2026-11-19T12:00:02.000Z" }], liveTurns: { endUser: 0, assistantTurnIDs: ["running", "gone"] } }, capped, 150)).toEqual({ scope: "assistantDay", retryAt: "2026-11-19T12:00:05.000Z" });
    expect(limitHit({ ...full, assistantHolds: [title] }, capped, 200)).toEqual({ scope: "assistantDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(limitHit({ ...full, assistantHolds: [{ ...title, tokens: 200, expiresAt: "2026-11-20T00:01:00.000Z" }] }, capped, 200)).toEqual({ scope: "assistantDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(limitHit({ ...full, assistantMonthUsed: 450, assistantHolds: [running], liveTurns: { endUser: 0, assistantTurnIDs: ["running"] } }, capped, 100)).toEqual({ scope: "assistantMonth", retryAt: "2026-11-19T12:00:05.000Z" });
  });

  it("put the Organization's month before the Assistant's caps, and those before the usage group and the End User", () => {
    const capped = { ...limits, tokensPerDay: 300, tokensPerMonth: 500 };
    const everyWindowFull = { ...windows, organizationUsed: 1_000, assistantDayUsed: 300, assistantMonthUsed: 500, usageGroupLimit: 10, usageGroupUsed: 10, endUserUsed: 100, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(1) } };
    expect(limitHit(everyWindowFull, capped, 1)).toMatchObject({ scope: "organizationMonth" });
    expect(limitHit({ ...everyWindowFull, organizationUsed: 0 }, capped, 1)).toMatchObject({ scope: "assistantMonth" });
    expect(limitHit({ ...everyWindowFull, organizationUsed: 0, assistantMonthUsed: 0 }, capped, 1)).toMatchObject({ scope: "assistantDay" });
    expect(limitHit({ ...everyWindowFull, organizationUsed: 0, assistantMonthUsed: 0, assistantDayUsed: 0 }, capped, 1)).toMatchObject({ scope: "usageGroupMonth" });
  });

  it("count the Turns running on the whole Assistant against its concurrent Turns, after the End User's own", () => {
    const capped = { ...limits, concurrentTurnsPerEndUser: 2, concurrentTurns: 3 };
    expect(limitHit({ ...windows, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(2) } }, capped, 0)).toBeUndefined();
    expect(limitHit({ ...windows, liveTurns: { endUser: 1, assistantTurnIDs: turnIDs(3) } }, capped, 0)).toEqual({ scope: "assistantConcurrentTurns", retryAt: "2026-11-19T12:00:05.000Z" });
    expect(limitHit({ ...windows, liveTurns: { endUser: 2, assistantTurnIDs: turnIDs(3) } }, capped, 0)).toMatchObject({ scope: "concurrentTurns" });
  });
});
