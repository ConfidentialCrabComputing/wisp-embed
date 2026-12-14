import { describe, expect, it } from "vitest";
import { limitHit } from "../src/turnLimits.js";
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
    meter.reported = { inputTokens: 480, cachedInputTokens: 100, outputTokens: 9 };
    expect(meteredUsage(meter, 500)).toEqual({ inputTokens: 480, cachedInputTokens: 100, outputTokens: 9, estimated: false });
  });
});

describe("a Turn's limits", () => {
  const windows = { organizationLimit: 1_000, organizationUsed: 0, monthEnd: "2026-12-01T00:00:00.000Z", usageGroupLimit: null, usageGroupUsed: 0, endUserUsed: 0, dayEnd: "2026-11-20T00:00:00.000Z", liveTurns: 0, concurrencyRetryAt: "2026-11-19T12:00:05.000Z" };
  const limits = { tokensPerEndUserPerDay: 100, concurrentTurnsPerEndUser: 1 };

  it("close a window already at its limit, the Organization's month first, then the usage group's month, then the End User's day, then their open Turns", () => {
    expect(limitHit(windows, limits)).toBeUndefined();
    expect(limitHit({ ...windows, organizationUsed: 999, usageGroupLimit: 500, usageGroupUsed: 499, endUserUsed: 99 }, limits)).toBeUndefined();
    expect(limitHit({ ...windows, organizationUsed: 1_000, usageGroupLimit: 500, usageGroupUsed: 500, endUserUsed: 100, liveTurns: 1 }, limits)).toEqual({ scope: "organizationMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupLimit: 500, usageGroupUsed: 500, endUserUsed: 100, liveTurns: 1 }, limits)).toEqual({ scope: "usageGroupMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupLimit: 0 }, limits)).toEqual({ scope: "usageGroupMonth", retryAt: "2026-12-01T00:00:00.000Z" });
    expect(limitHit({ ...windows, usageGroupUsed: 10_000 }, limits)).toBeUndefined();
    expect(limitHit({ ...windows, endUserUsed: 100, liveTurns: 1 }, limits)).toEqual({ scope: "endUserDay", retryAt: "2026-11-20T00:00:00.000Z" });
    expect(limitHit({ ...windows, liveTurns: 1 }, limits)).toEqual({ scope: "concurrentTurns", retryAt: "2026-11-19T12:00:05.000Z" });
  });
});
