import { describe, expect, it } from "vitest";
import { formatCost, formatEstimate } from "../src/usageCost.js";

describe("the usage cost", () => {
  it("shows a known cost, a lower bound when some records have no price, and a dash when none has one", () => {
    expect(formatCost({ costUSD: 1.5, records: 2, unpricedRecords: 0 })).toBe(
      "$1.50",
    );
    expect(
      formatEstimate({ costUSD: 1.5, records: 2, unpricedRecords: 0 }),
    ).toBe("≈ $1.50");
    expect(formatCost({ costUSD: 0.002, records: 1, unpricedRecords: 0 })).toBe(
      "< $0.01",
    );
    expect(
      formatEstimate({ costUSD: 0.002, records: 1, unpricedRecords: 0 }),
    ).toBe("< $0.01");
    expect(formatCost({ costUSD: 412.8, records: 3, unpricedRecords: 1 })).toBe(
      "≥ $412.80",
    );
    expect(
      formatEstimate({ costUSD: 412.8, records: 3, unpricedRecords: 1 }),
    ).toBe("≥ $412.80");
    expect(formatCost({ costUSD: 0, records: 2, unpricedRecords: 2 })).toBe(
      "—",
    );
    expect(formatEstimate({ costUSD: 0, records: 2, unpricedRecords: 2 })).toBe(
      "—",
    );
  });
});
