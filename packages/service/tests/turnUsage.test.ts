import { describe, expect, it } from "vitest";
import type { AssembledRequest } from "../src/requestAssembly.js";
import { turnUsage } from "../src/turnAnswer.js";
import type { Answer, CallUsage } from "../src/turnAnswer.js";

const prepared: AssembledRequest = { messages: [], historyStart: 0, shorterStart: undefined, passageCount: 0, estimatedTokens: 120, documentScale: 1, carriesDocuments: false };
const failed: Answer["result"] = { content: { kind: "turnFailed", reason: "cancelled" } };
const reported: CallUsage = { attempt: 0, inputTokens: 10, cachedInputTokens: 0, outputTokens: 2, estimated: false };
const unreported: CallUsage = { attempt: 1, inputTokens: 90, cachedInputTokens: 0, outputTokens: 0, estimated: true };
const estimate: CallUsage = { attempt: 0, inputTokens: 120, cachedInputTokens: 0, outputTokens: 0, estimated: true };

describe("the usage of a Turn", () => {
  it("is what its calls recorded when the cancellation did not end it, or when its last call reported", () => {
    expect(turnUsage({ result: failed, usage: [], unreported }, false, prepared, true)).toEqual([]);
    expect(turnUsage({ result: failed, usage: [reported] }, true, prepared, true)).toEqual([reported]);
  });

  it("adds the estimate of a retry that left unreported to what the first call recorded", () => {
    expect(turnUsage({ result: failed, usage: [reported], unreported }, true, prepared, false)).toEqual([reported, unreported]);
  });

  it("charges a Turn the cancellation ended the estimate of its last call that left, whatever its Assistant", () => {
    expect(turnUsage({ result: failed, usage: [], unreported }, true, prepared, false)).toEqual([unreported]);
  });

  it("charges the prepared request when no call left, only on an Assistant without a backend", () => {
    expect([turnUsage({ result: failed, usage: [] }, true, prepared, true), turnUsage({ result: failed, usage: [] }, true, prepared, false), turnUsage({ result: failed, usage: [] }, true, undefined, true)]).toEqual([[estimate], [], []]);
  });
});
