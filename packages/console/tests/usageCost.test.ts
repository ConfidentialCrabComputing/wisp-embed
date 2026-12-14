import { describe, expect, it } from "vitest";
import { formatCost, formatEstimate } from "../src/usageCost.js";

describe("the usage cost", () => {
  it("shows a known cost, a lower bound when some token records have no price, and a dash when none has one", () => {
    const known = { costUSD: 1.5, unpricedRecords: 0, tokenRecords: 2 };
    expect(formatCost(known)).toBe("$1.50");
    expect(formatEstimate(known)).toBe("≈ $1.50");
    const tiny = { costUSD: 0.002, unpricedRecords: 0, tokenRecords: 1 };
    expect(formatCost(tiny)).toBe("< $0.01");
    expect(formatEstimate(tiny)).toBe("< $0.01");
    const partial = { costUSD: 412.8, unpricedRecords: 1, tokenRecords: 3 };
    expect(formatCost(partial)).toBe("≥ $412.80");
    expect(formatEstimate(partial)).toBe("≥ $412.80");
    const freeAndRetired = { costUSD: 0, unpricedRecords: 1, tokenRecords: 2 };
    expect(formatCost(freeAndRetired)).toBe("≥ $0.00");
    const retired = { costUSD: 0, unpricedRecords: 3, tokenRecords: 3 };
    expect(formatCost(retired)).toBe("—");
    expect(formatEstimate(retired)).toBe("—");
  });
});
