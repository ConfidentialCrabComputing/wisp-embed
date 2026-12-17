import { describe, expect, it } from "vitest";
import { legacyCallsPerRound, maxCallsPerRound } from "@usewisp/embed-protocol/turn";
import { createCallDrafts } from "../src/toolCalls.js";
import { TurnFailure } from "../src/turnFailure.js";

const defined = new Map([
  ["getBalance", { parameters: { type: "object", properties: { currency: { type: "string" } } }, timeoutSeconds: 30 }],
  ["refund", { parameters: { type: "object", properties: { amount: { type: "number", minimum: 1 } }, required: ["amount"], additionalProperties: false }, timeoutSeconds: 120 }],
]);

function finished(deltas: Parameters<ReturnType<typeof createCallDrafts>["add"]>[0][], callsPerRound = maxCallsPerRound) {
  const drafts = createCallDrafts(callsPerRound);
  for (const chunk of deltas) {
    drafts.add(chunk);
  }
  return drafts.finish(defined);
}

function failureOf(work: () => unknown): string | undefined {
  try {
    work();
  } catch (error) {
    if (error instanceof TurnFailure) {
      return `${error.reason}:${error.outcome}`;
    }
    throw error;
  }
  return undefined;
}

describe("streamed tool calls", () => {
  it("are joined by index from interleaved fragments and ordered by index", () => {
    expect(
      finished([
        [{ index: 1, id: "call_", type: "function", function: { name: "ref", arguments: '{"amount":' } }],
        [{ index: 0, id: "call_a", function: { name: "getBalance", arguments: '{"curr' } }],
        [{ index: 1, id: "b", function: { name: "und", arguments: "2}" } }],
        [{ index: 0, function: { arguments: 'ency":"EUR"}' } }],
      ]),
    ).toEqual([
      { callID: "call_a", name: "getBalance", timeoutSeconds: 30, arguments: { currency: "EUR" } },
      { callID: "call_b", name: "refund", timeoutSeconds: 120, arguments: { amount: 2 } },
    ]);
  });

  it("keep calls with unusable arguments or an undefined tool, marked so they never run", () => {
    const call = (index: number, name: string, text: string) => [{ index, id: `c${index}`, function: { name, arguments: text } }];
    const deep = `${'{"a":'.repeat(64)}1${"}".repeat(64)}`;
    const deeper = `${'{"a":'.repeat(65)}1${"}".repeat(65)}`;
    expect(
      finished([
        call(0, "getBalance", "{not json"),
        call(1, "getBalance", '["EUR"]'),
        call(2, "getBalance", "null"),
        call(3, "deleteEverything", '{"everything":true}'),
        call(4, "deleteEverything", "{bad"),
        call(5, "getBalance", deeper),
        call(6, "getBalance", deep),
      ]),
    ).toEqual([
      { callID: "c0", name: "getBalance", timeoutSeconds: 30, arguments: {}, problem: "malformedArguments" },
      { callID: "c1", name: "getBalance", timeoutSeconds: 30, arguments: {}, problem: "malformedArguments" },
      { callID: "c2", name: "getBalance", timeoutSeconds: 30, arguments: {}, problem: "malformedArguments" },
      { callID: "c3", name: "deleteEverything", arguments: { everything: true }, problem: "unknownTool" },
      { callID: "c4", name: "deleteEverything", arguments: {}, problem: "unknownTool" },
      { callID: "c5", name: "getBalance", timeoutSeconds: 30, arguments: {}, problem: "malformedArguments" },
      { callID: "c6", name: "getBalance", timeoutSeconds: 30, arguments: JSON.parse(deep) as Record<string, unknown> },
    ]);
  });

  it("keep calls whose arguments break their tool's parameters, with the violations, so they never run", () => {
    const call = (index: number, name: string, text: string) => [{ index, id: `c${index}`, function: { name, arguments: text } }];
    expect(finished([call(0, "getBalance", '{"currency":5}'), call(1, "refund", '{"amount":0.5,"note":"x"}'), call(2, "refund", "{}"), call(3, "refund", '{"amount":3}')])).toEqual([
      { callID: "c0", name: "getBalance", timeoutSeconds: 30, arguments: { currency: 5 }, problem: "invalidArguments", violations: ["/currency must be string"] },
      { callID: "c1", name: "refund", timeoutSeconds: 120, arguments: { amount: 0.5, note: "x" }, problem: "invalidArguments", violations: ["/ must NOT have additional properties: note"] },
      { callID: "c2", name: "refund", timeoutSeconds: 120, arguments: {}, problem: "invalidArguments", violations: ["/ must have required property 'amount'"] },
      { callID: "c3", name: "refund", timeoutSeconds: 120, arguments: { amount: 3 } },
    ]);
    const drafts = createCallDrafts(maxCallsPerRound);
    drafts.add(call(0, "broken", "{}"));
    expect(drafts.finish(new Map([["broken", { parameters: { type: "object", properties: { a: { $ref: "#/$defs/missing" } } }, timeoutSeconds: 5 }]]))).toEqual([{ callID: "c0", name: "broken", arguments: {}, problem: "invalidArguments", violations: [], timeoutSeconds: 5 }]);
  });

  it("refuse the whole round for a missing, repeated or overlong id, a missing name or another type, and apart for more calls than the round allows", () => {
    const invalid = "modelFailed:toolCallsInvalid";
    expect(failureOf(() => finished([[{ index: 0, function: { name: "refund", arguments: "{}" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", function: { arguments: "{}" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "same", function: { name: "refund" } }], [{ index: 1, id: "same", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x".repeat(257), function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: "custom", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: "", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: null, function: { name: "refund" } }]]))).toBeUndefined();
    const calls = (count: number, first = 0) => Array.from({ length: count }, (_, index) => ({ index: index + first, id: `c${index}`, function: { name: "refund" } }));
    expect(failureOf(() => finished([calls(64)]))).toBeUndefined();
    expect(failureOf(() => finished([calls(65)]))).toBe("modelFailed:tooManyToolCalls");
    expect(failureOf(() => finished([calls(65, 1)]))).toBe("modelFailed:tooManyToolCalls");
    expect(failureOf(() => finished([calls(16)], legacyCallsPerRound))).toBeUndefined();
    expect(failureOf(() => finished([calls(17)], legacyCallsPerRound))).toBe("modelFailed:tooManyToolCalls");
    expect(finished([[{ index: 3, id: "b", function: { name: "refund", arguments: '{"amount":2}' } }, { index: 1, id: "a", function: { name: "refund", arguments: '{"amount":1}' } }]]).map((call) => call.callID)).toEqual(["a", "b"]);
    expect(failureOf(() => finished([[{ index: 15, id: "x".repeat(256), function: { name: "refund" } }]]))).toBeUndefined();
  });

  it("count the UTF-8 bytes of the ids, names and arguments they add", () => {
    const drafts = createCallDrafts(maxCallsPerRound);
    expect(drafts.add([{ index: 0, id: "x", function: { name: "refund", arguments: "é" } }])).toBe(9);
    expect(drafts.add([])).toBe(0);
    expect(drafts.count()).toBe(1);
  });
});
