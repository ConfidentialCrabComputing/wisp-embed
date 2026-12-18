import { describe, expect, it } from "vitest";
import { createIssuanceGate } from "../src/issuanceGate.js";

describe("the issuance gate", () => {
  it("lets each Assistant issue its burst, then one token per refill, with the wait to the next one", () => {
    let now = 0;
    const gate = createIssuanceGate({ perSecond: 0.5, burst: 2 }, () => now);
    expect([gate.admit("a"), gate.admit("a"), gate.admit("a")]).toEqual([undefined, undefined, { retryAfter: "2" }]);
    expect(gate.admit("b")).toBeUndefined();
    now = 1_000;
    expect(gate.admit("a")).toEqual({ retryAfter: "1" });
    now = 2_000;
    expect([gate.admit("a"), gate.admit("a")]).toEqual([undefined, { retryAfter: "2" }]);
  });

  it("forgets the Assistants whose bucket is full again once it tracks too many, and keeps limiting the others", () => {
    let now = 0;
    const gate = createIssuanceGate({ perSecond: 1, burst: 1 }, () => now);
    for (let index = 0; index < 9_999; index += 1) {
      gate.admit(`quiet-${index}`);
    }
    now = 1_500;
    expect(gate.admit("busy")).toBeUndefined();
    now = 1_600;
    expect(gate.admit("new")).toBeUndefined();
    expect(gate.admit("busy")).toEqual({ retryAfter: "1" });
    expect(gate.admit("quiet-0")).toBeUndefined();
  });
});
