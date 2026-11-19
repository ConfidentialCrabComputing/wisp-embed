import { describe, expect, it } from "vitest";
import { estimatedTokens, fittingHistoryStart, nextHistoryStart } from "../src/contextWindow.js";
import type { WindowUnit } from "../src/contextWindow.js";

function exchange(question: number, ...rest: number[]): WindowUnit[] {
  return [{ sequence: question, bytes: 300, boundary: true }, ...rest.map((sequence) => ({ sequence, bytes: 300, boundary: false }))];
}

const history = [...exchange(1, 2), ...exchange(3, 4, 5, 5, 6), ...exchange(7, 8), ...exchange(9, 10), ...exchange(11)];

describe("the history start", () => {
  it("estimates three bytes a token, rounded up", () => {
    expect([estimatedTokens(0), estimatedTokens(1), estimatedTokens(3), estimatedTokens(4)]).toEqual([0, 1, 1, 2]);
  });

  it("moves to the first End User message past half of what is kept, never into a tool round", () => {
    expect(nextHistoryStart(history, 0)).toBe(7);
    expect(nextHistoryStart(history, 3)).toBe(7);
    expect(nextHistoryStart(history, 7)).toBe(11);
    expect(nextHistoryStart(history, 9)).toBe(11);
  });

  it("moves to the current question when the middle falls in the current exchange, and has no step left from it", () => {
    const heavy = [...exchange(1, 2), { sequence: 3, bytes: 3_000, boundary: true }, { sequence: 4, bytes: 9_000, boundary: false }];
    expect(nextHistoryStart(heavy, 0)).toBe(3);
    expect(nextHistoryStart(heavy, 3)).toBeUndefined();
    expect(nextHistoryStart(exchange(1, 2), 0)).toBeUndefined();
    expect(nextHistoryStart(exchange(5, 6), 3)).toBeUndefined();
  });

  it("keeps the stored start while the request fits, and halves until it does", () => {
    const budget = { contextTokens: 2_000, outputTokens: 0 };
    expect(fittingHistoryStart(history, 0, budget, 0)).toBe(0);
    expect(fittingHistoryStart(history, 0, budget, 3)).toBe(3);
    expect(fittingHistoryStart(history, 0, { contextTokens: 1_000, outputTokens: 0 }, 0)).toBe(7);
    expect(fittingHistoryStart(history, 0, { contextTokens: 1_000, outputTokens: 0 }, 9)).toBe(9);
    expect(fittingHistoryStart(history, 0, { contextTokens: 1_000, outputTokens: 600 }, 0)).toBe(11);
    expect(fittingHistoryStart(history, 1_800, { contextTokens: 1_000, outputTokens: 0 }, 0)).toBe(11);
  });

  it("answers nothing when even the current exchange does not fit", () => {
    expect(fittingHistoryStart(history, 0, { contextTokens: 99, outputTokens: 0 }, 0)).toBeUndefined();
    expect(fittingHistoryStart(history, 3_000, { contextTokens: 1_000, outputTokens: 0 }, 11)).toBeUndefined();
  });
});
