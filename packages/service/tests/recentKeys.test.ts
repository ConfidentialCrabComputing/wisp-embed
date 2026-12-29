import { describe, expect, it } from "vitest";
import { createRecentKeys } from "../src/recentKeys.js";

describe("recent keys", () => {
  it("drops the key added first once they hold more than their limit", () => {
    const keys = createRecentKeys(2, 60_000, () => 0);
    keys.add("a");
    keys.add("b");
    keys.add("c");
    expect(["a", "b", "c"].map(keys.has)).toEqual([false, true, true]);
  });

  it("moves a key added again to the end, so it is dropped last", () => {
    const keys = createRecentKeys(2, 60_000, () => 0);
    keys.add("a");
    keys.add("b");
    keys.add("a");
    keys.add("c");
    expect(["a", "b", "c"].map(keys.has)).toEqual([true, false, true]);
  });

  it("forgets a key once its lifetime has passed", () => {
    let clock = 0;
    const keys = createRecentKeys(2, 60_000, () => clock);
    keys.add("a");
    clock = 59_999;
    expect(keys.has("a")).toBe(true);
    clock = 60_000;
    expect(keys.has("a")).toBe(false);
  });
});
