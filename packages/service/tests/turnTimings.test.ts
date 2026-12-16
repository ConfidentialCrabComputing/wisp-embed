import { describe, expect, it } from "vitest";
import { turnTimings } from "../src/turnTimings.js";
import { createMeter } from "../src/usageMeter.js";

const reported = { inputTokens: 1_000, cachedInputTokens: 0, outputTokens: 300 };

describe("the timings of a Turn", () => {
  it("measure the wait from acceptance to the model request, the first token and the output speed up to the last token, in whole milliseconds", () => {
    const meter = { ...createMeter(), providerID: "tinfoil", requestedAt: 1_000.4, firstTokenAt: 1_640.6, lastTokenAt: 4_640.6, reported };
    expect(turnTimings(meter, 880.2)).toEqual({ providerID: "tinfoil", waitMs: 120, firstTokenMs: 640, outputTokensPerSecond: 100 });
  });

  it("leave out the first token and the speed of an answer without output, and the speed when less than 100 ms passed between the first and the last token", () => {
    const empty = { ...createMeter(), providerID: "redpill", requestedAt: 10, reported };
    expect(turnTimings(empty, 0)).toEqual({ providerID: "redpill", waitMs: 10 });
    expect(turnTimings({ ...empty, firstTokenAt: 50, lastTokenAt: 50 }, 0)).toEqual({ providerID: "redpill", waitMs: 10, firstTokenMs: 40 });
    expect(turnTimings({ ...empty, firstTokenAt: 51, lastTokenAt: 150 }, 0)).toEqual({ providerID: "redpill", waitMs: 10, firstTokenMs: 41 });
    expect(turnTimings({ ...empty, firstTokenAt: 50, lastTokenAt: 150 }, 0)).toEqual({ providerID: "redpill", waitMs: 10, firstTokenMs: 40, outputTokensPerSecond: 3000 });
  });

  it("are absent when no provider answered, and never negative", () => {
    expect(turnTimings(undefined, 0)).toBeUndefined();
    expect(turnTimings({ ...createMeter(), requestedAt: 10 }, 0)).toBeUndefined();
    expect(turnTimings({ ...createMeter(), providerID: "redpill" }, 0)).toBeUndefined();
    expect(turnTimings({ ...createMeter(), providerID: "redpill", requestedAt: 10 }, 15)).toEqual({ providerID: "redpill", waitMs: 0 });
  });
});
