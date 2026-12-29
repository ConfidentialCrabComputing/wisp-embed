import { describe, expect, it } from "vitest";
import { createMintRefusals } from "../src/mintRefusals.js";

const off = { status: 403, outcome: "publicAccessOff" } as const;
const origin = { status: 403, outcome: "originNotAllowed" } as const;

describe("the public mint's refusals", () => {
  it("drop the refusal remembered first once they hold more than their limit", () => {
    const refusals = createMintRefusals(2, () => 1);
    refusals.remember(0, "a", off);
    refusals.remember(0, "b", off);
    refusals.remember(0, "c", off);
    expect(["a", "b", "c"].map((assistantID) => refusals.find(assistantID, undefined))).toEqual([undefined, off, off]);
  });

  it("move a refusal remembered again to the end, so it is dropped last", () => {
    const refusals = createMintRefusals(2, () => 1);
    refusals.remember(0, "a", off);
    refusals.remember(0, "b", off);
    refusals.remember(0, "a", off);
    refusals.remember(0, "c", off);
    expect(["a", "b", "c"].map((assistantID) => refusals.find(assistantID, undefined))).toEqual([off, undefined, off]);
  });

  it("forget a refusal once its minute has passed", () => {
    let clock = 1;
    const refusals = createMintRefusals(2, () => clock);
    refusals.remember(0, "a", off);
    clock = 60_000;
    expect(refusals.find("a", undefined)).toEqual(off);
    clock = 60_001;
    expect(refusals.find("a", undefined)).toBeUndefined();
  });

  it("keep a refused origin apart from the Assistant's other origins", () => {
    const refusals = createMintRefusals(10, () => 1);
    refusals.remember(0, "a", origin, "https://evil.example");
    expect([refusals.find("a", "https://evil.example"), refusals.find("a", "https://app.example.com"), refusals.find("a", undefined)]).toEqual([origin, undefined, undefined]);
  });

  it("forget every refusal of an Assistant that changed, and only of that one", () => {
    const refusals = createMintRefusals(10, () => 1);
    refusals.remember(0, "a", off);
    refusals.remember(0, "a", origin, "https://evil.example");
    refusals.remember(0, "b", off);
    refusals.forget("a");
    expect([refusals.find("a", "https://evil.example"), refusals.find("b", undefined)]).toEqual([undefined, off]);
  });

  it("store nothing for a read that started before the Assistant changed", () => {
    let clock = 1;
    const refusals = createMintRefusals(10, () => clock);
    const read = refusals.startRead();
    clock = 2;
    refusals.forget("a");
    clock = 3;
    refusals.remember(read, "a", off);
    expect(refusals.find("a", undefined)).toBeUndefined();
    refusals.remember(refusals.startRead(), "a", off);
    expect(refusals.find("a", undefined)).toEqual(off);
  });

  it("keep unknown Assistants and refused origins from pushing out a stored Assistant's refusal", () => {
    const refusals = createMintRefusals(2, () => 1);
    refusals.remember(0, "real", off);
    for (const assistantID of ["x", "y", "z"]) {
      refusals.remember(0, assistantID, { status: 404, outcome: "assistantNotFound" });
      refusals.remember(0, "real", origin, `https://${assistantID}.example`);
    }
    expect(refusals.find("real", undefined)).toEqual(off);
  });

  it("store nothing for a read older than a change it no longer tracks", () => {
    let clock = 1;
    const refusals = createMintRefusals(1, () => clock);
    const read = refusals.startRead();
    clock = 2;
    refusals.forget("a");
    clock = 3;
    refusals.forget("b");
    refusals.remember(read, "a", off);
    expect(refusals.find("a", undefined)).toBeUndefined();
  });
});
