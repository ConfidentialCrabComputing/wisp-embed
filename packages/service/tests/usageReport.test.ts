import { describe, expect, it } from "vitest";
import { loadCatalogue } from "../src/catalogue.js";
import { reportPeriodSchema, tokenCost } from "../src/usageReports.js";
import { fixtureCataloguePath } from "./helpers/stack.js";

const catalogue = loadCatalogue(fixtureCataloguePath);

function issuesOf(query: Record<string, string>): { path: string; message: string }[] {
  const parsed = reportPeriodSchema.safeParse(query);
  if (parsed.success) {
    return [];
  }
  return parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
}

describe("the usage report period", () => {
  it("reads a period by day unless another granularity is asked", () => {
    expect(reportPeriodSchema.parse({ from: "2026-02-01", to: "2026-02-28" })).toEqual({ from: "2026-02-01", to: "2026-02-28", granularity: "day" });
    expect(reportPeriodSchema.parse({ from: "2026-02-01", to: "2026-02-01", granularity: "hour" })).toEqual({ from: "2026-02-01", to: "2026-02-01", granularity: "hour" });
  });

  it("accepts 366 days at day, week and month granularity, and 31 days by hour", () => {
    for (const granularity of ["day", "week", "month"]) {
      expect(issuesOf({ from: "2028-01-01", to: "2028-12-31", granularity })).toEqual([]);
    }
    expect(issuesOf({ from: "2026-01-01", to: "2026-01-31", granularity: "hour" })).toEqual([]);
  });

  it("refuses a missing, malformed or impossible date with only the field that is wrong", () => {
    expect(issuesOf({ to: "2026-02-01" }).map((issue) => issue.path)).toEqual(["from"]);
    expect(issuesOf({ from: "2026-02-30", to: "2026-03-01" })).toEqual([{ path: "from", message: "The date is a real date written YYYY-MM-DD" }]);
    expect(issuesOf({ from: "2026-02-01", to: "2026-2-3" }).map((issue) => issue.path)).toEqual(["to"]);
    expect(issuesOf({ from: "0000-12-31", to: "0001-01-01" })).toEqual([{ path: "from", message: "The year is 0001 or later" }]);
    expect(issuesOf({ from: "2026-02-01", to: "2026-02-03", granularity: "year" }).map((issue) => issue.path)).toEqual(["granularity"]);
  });

  it("refuses an end before the start and a period longer than the granularity allows", () => {
    expect(issuesOf({ from: "2026-02-02", to: "2026-02-01" })).toEqual([{ path: "to", message: "The end is before the start" }]);
    expect(issuesOf({ from: "2026-01-01", to: "2027-01-02" })).toEqual([{ path: "to", message: "A report by day covers at most 366 days" }]);
    expect(issuesOf({ from: "2026-01-01", to: "2026-02-01", granularity: "hour" })).toEqual([{ path: "to", message: "A report by hour covers at most 31 days" }]);
  });
});

describe("the cost of a usage row", () => {
  const tokens = { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 100_000 };

  it("prices fresh input, cached input and output at the model's published rates", () => {
    expect(tokenCost(tokens, catalogue.find("fake-other"))).toBeCloseTo(0.6 * 0.5 + 0.4 * 0.25 + 0.1 * 3, 10);
  });

  it("prices cached input at the input rate when the model has no cached rate, and output at the highest provider rate", () => {
    expect(tokenCost(tokens, catalogue.find("fake-model"))).toBeCloseTo(1 * 0.2 + 0.1 * 2, 10);
  });

  it("gives an unknown cost, not zero, for tokens of a model no longer in the catalogue", () => {
    expect(tokenCost(tokens, undefined)).toBeNull();
  });

  it("costs nothing when there are no tokens, whatever the model", () => {
    expect(tokenCost({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }, undefined)).toBe(0);
  });
});
