import { describe, expect, it } from "vitest";
import { createMintRefusals } from "../src/mintRefusals.js";

const off = { status: 403, outcome: "publicAccessOff" } as const;
const origin = { status: 403, outcome: "originNotAllowed" } as const;

describe("the public mint's refusals", () => {
  it("drop the refusal remembered first once they hold more than their limit", () => {
    const refusals = createMintRefusals(2, () => 0);
    refusals.remember("a", off);
    refusals.remember("b", off);
    refusals.remember("c", off);
    expect(["a", "b", "c"].map((assistantID) => refusals.find(assistantID, undefined))).toEqual([undefined, off, off]);
  });

  it("move a refusal remembered again to the end, so it is dropped last", () => {
    const refusals = createMintRefusals(2, () => 0);
    refusals.remember("a", off);
    refusals.remember("b", off);
    refusals.remember("a", off);
    refusals.remember("c", off);
    expect(["a", "b", "c"].map((assistantID) => refusals.find(assistantID, undefined))).toEqual([off, undefined, off]);
  });

  it("forget a refusal once its minute has passed", () => {
    let clock = 0;
    const refusals = createMintRefusals(2, () => clock);
    refusals.remember("a", off);
    clock = 59_999;
    expect(refusals.find("a", undefined)).toEqual(off);
    clock = 60_000;
    expect(refusals.find("a", undefined)).toBeUndefined();
  });

  it("keep a refused origin apart from the Assistant's other origins", () => {
    const refusals = createMintRefusals(10, () => 0);
    refusals.remember("a", origin, "https://evil.example");
    expect([refusals.find("a", "https://evil.example"), refusals.find("a", "https://app.example.com"), refusals.find("a", undefined)]).toEqual([origin, undefined, undefined]);
  });

  it("forget every refusal of an Assistant that changed, and only of that one", () => {
    const refusals = createMintRefusals(10, () => 0);
    refusals.remember("a", off);
    refusals.remember("a", origin, "https://evil.example");
    refusals.remember("b", off);
    refusals.forget("a");
    expect([refusals.find("a", "https://evil.example"), refusals.find("b", undefined)]).toEqual([undefined, off]);
  });
});
