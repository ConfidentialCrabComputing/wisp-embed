import { describe, expect, it } from "vitest";
import { createRecentMap } from "../src/recentMap.js";

describe("a recent map", () => {
  it("drops the entry set first once it holds more than its limit", () => {
    const entries = createRecentMap<number>(2, 60_000, () => 0);
    entries.set("a", 1);
    entries.set("b", 2);
    entries.set("c", 3);
    expect(["a", "b", "c"].map(entries.get)).toEqual([undefined, 2, 3]);
  });

  it("moves an entry set again to the end, with its new value, so it is dropped last", () => {
    const entries = createRecentMap<number>(2, 60_000, () => 0);
    entries.set("a", 1);
    entries.set("b", 2);
    entries.set("a", 4);
    entries.set("c", 3);
    expect(["a", "b", "c"].map(entries.get)).toEqual([4, undefined, 3]);
  });

  it("forgets an entry once its lifetime has passed", () => {
    let clock = 0;
    const entries = createRecentMap<number>(2, 60_000, () => clock);
    entries.set("a", 1);
    clock = 59_999;
    expect(entries.get("a")).toBe(1);
    clock = 60_000;
    expect(entries.get("a")).toBeUndefined();
  });
});
