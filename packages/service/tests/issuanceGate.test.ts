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

  it("takes back a token it refunds, up to the burst, and ignores a key it does not track", () => {
    const gate = createIssuanceGate({ perSecond: 0.001, burst: 1 }, () => 0);
    expect(gate.admit("a")).toBeUndefined();
    gate.refund("a");
    gate.refund("a");
    gate.refund("unknown");
    expect([gate.admit("a"), gate.admit("a"), gate.admit("unknown")]).toEqual([undefined, { retryAfter: "1000" }, undefined]);
  });

  it("tells whether a key has a token without taking it, and tracks no key it peeks", () => {
    let now = 0;
    const gate = createIssuanceGate({ perSecond: 0.5, burst: 1 }, () => now);
    expect([gate.peek("a"), gate.admit("a"), gate.peek("a"), gate.peek("a")]).toEqual([undefined, undefined, { retryAfter: "2" }, { retryAfter: "2" }]);
    now = 2_000;
    expect([gate.peek("a"), gate.admit("a"), gate.admit("a")]).toEqual([undefined, undefined, { retryAfter: "2" }]);
    for (let index = 0; index < 10_000; index += 1) {
      gate.peek(`peeked-${index}`);
    }
    expect(gate.admit("a")).toEqual({ retryAfter: "2" });
  });

  it("forgets the least recently used Assistant once it tracks too many, and keeps limiting the others", () => {
    const gate = createIssuanceGate({ perSecond: 0.001, burst: 1 }, () => 0);
    expect(gate.admit("busy")).toBeUndefined();
    for (let index = 0; index < 9_999; index += 1) {
      gate.admit(`quiet-${index}`);
    }
    expect(gate.admit("busy")).toEqual({ retryAfter: "1000" });
    expect(gate.admit("new")).toBeUndefined();
    expect(gate.admit("quiet-0")).toBeUndefined();
    expect([gate.admit("busy"), gate.admit("quiet-9998")]).toEqual([{ retryAfter: "1000" }, { retryAfter: "1000" }]);
  });
});
