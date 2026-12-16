import { describe, expect, it } from "vitest";
import type { UsageReport } from "../src/managementAPI.js";
import {
  bucketKeys,
  bucketSums,
  bucketTick,
  estimatedCalls,
  sumBy,
} from "../src/usageSums.js";

type Row = UsageReport["rows"][number];

function row(bucket: string, inputTokens: number, costUSD: number): Row {
  return {
    bucket,
    assistantID: "assistant",
    modelID: "model",
    inputTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    dictatedSeconds: 0,
    records: 1,
    estimatedRecords: 0,
    unpricedRecords: 0,
    costUSD,
  };
}

describe("usage buckets", () => {
  it("lists every hour, day, week and month of a period", () => {
    const hours = bucketKeys({
      from: "2026-02-01",
      to: "2026-02-28",
      granularity: "hour",
    });
    expect(hours).toHaveLength(28 * 24);
    expect(hours[0]).toBe("2026-02-01T00:00:00Z");
    expect(hours.at(-1)).toBe("2026-02-28T23:00:00Z");
    const days = bucketKeys({
      from: "2026-02-01",
      to: "2026-02-28",
      granularity: "day",
    });
    expect(days).toHaveLength(28);
    expect(days.at(-1)).toBe("2026-02-28");
    expect(
      bucketKeys({ from: "2026-02-01", to: "2026-02-28", granularity: "week" }),
    ).toEqual([
      "2026-01-26",
      "2026-02-02",
      "2026-02-09",
      "2026-02-16",
      "2026-02-23",
    ]);
    const months = bucketKeys({
      from: "2025-01-01",
      to: "2025-12-31",
      granularity: "month",
    });
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2025-01-01");
    expect(months.at(-1)).toBe("2025-12-01");
  });

  it("puts zero in the buckets without usage and keeps a bucket the period does not list", () => {
    const sums = bucketSums({
      from: "2026-02-01",
      to: "2026-02-03",
      granularity: "day",
      rows: [
        row("2026-02-02", 100, 0.5),
        row("2026-02-02", 50, 0.25),
        row("2026-02-09", 7, 0),
      ],
    });
    expect(sums.map((sum) => [sum.key, sum.inputTokens, sum.costUSD])).toEqual([
      ["2026-02-01", 0, 0],
      ["2026-02-02", 150, 0.75],
      ["2026-02-03", 0, 0],
      ["2026-02-09", 7, 0],
    ]);
  });

  it("adds up the cached input and the estimated records, and names the estimated calls", () => {
    const sums = sumBy(
      [
        { ...row("2026-02-02", 100, 0.5), cachedInputTokens: 40, estimatedRecords: 1 },
        { ...row("2026-02-02", 50, 0.25), cachedInputTokens: 10, estimatedRecords: 2 },
      ],
      (entry) => entry.bucket,
    );
    expect(sums.map((sum) => [sum.cachedInputTokens, sum.estimatedRecords])).toEqual([[50, 3]]);
    const empty = bucketSums({ from: "2026-02-01", to: "2026-02-01", granularity: "day", rows: [] });
    expect(empty.map((sum) => [sum.cachedInputTokens, sum.estimatedRecords])).toEqual([[0, 0]]);
    expect(estimatedCalls(1)).toBe("1 estimated call");
    expect(estimatedCalls(1_200)).toBe("1,200 estimated calls");
  });

  it("writes short axis labels", () => {
    expect(bucketTick("2026-02-02T14:00:00Z", "hour")).toBe("2 Feb");
    expect(bucketTick("2026-02-02", "day")).toBe("2 Feb");
    expect(bucketTick("2026-01-26", "week")).toBe("26 Jan");
    expect(bucketTick("2026-03-01", "month")).toBe("Mar");
  });
});
