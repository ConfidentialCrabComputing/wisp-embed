import { describe, expect, it } from "vitest";
import { createCallDrafts } from "../src/toolCalls.js";
import { TurnFailure } from "../src/turnFailure.js";

const defined = new Set(["getBalance", "refund"]);

function finished(deltas: Parameters<ReturnType<typeof createCallDrafts>["add"]>[0][]) {
  const drafts = createCallDrafts();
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
        [{ index: 1, id: "call_", type: "function", function: { name: "ref", arguments: "" } }],
        [{ index: 0, id: "call_a", function: { name: "getBalance", arguments: '{"curr' } }],
        [{ index: 1, id: "b", function: { name: "und", arguments: "" } }],
        [{ index: 0, function: { arguments: 'ency":"EUR"}' } }],
      ]),
    ).toEqual([
      { callID: "call_a", name: "getBalance", arguments: { currency: "EUR" } },
      { callID: "call_b", name: "refund", arguments: {} },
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
      { callID: "c0", name: "getBalance", arguments: {}, problem: "malformedArguments" },
      { callID: "c1", name: "getBalance", arguments: {}, problem: "malformedArguments" },
      { callID: "c2", name: "getBalance", arguments: {}, problem: "malformedArguments" },
      { callID: "c3", name: "deleteEverything", arguments: { everything: true }, problem: "unknownTool" },
      { callID: "c4", name: "deleteEverything", arguments: {}, problem: "unknownTool" },
      { callID: "c5", name: "getBalance", arguments: {}, problem: "malformedArguments" },
      { callID: "c6", name: "getBalance", arguments: JSON.parse(deep) as Record<string, unknown> },
    ]);
  });

  it("refuse the whole round for a missing, repeated or overlong id, a missing name, another type or more than 16 calls", () => {
    const invalid = "modelFailed:toolCallsInvalid";
    expect(failureOf(() => finished([[{ index: 0, function: { name: "refund", arguments: "{}" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", function: { arguments: "{}" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "same", function: { name: "refund" } }], [{ index: 1, id: "same", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x".repeat(257), function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: "custom", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: "", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 0, id: "x", type: null, function: { name: "refund" } }]]))).toBeUndefined();
    expect(failureOf(() => finished([[{ index: 16, id: "x", function: { name: "refund" } }]]))).toBe(invalid);
    expect(failureOf(() => finished([[{ index: 15, id: "x".repeat(256), function: { name: "refund" } }]]))).toBeUndefined();
  });

  it("count the UTF-8 bytes of the ids, names and arguments they add", () => {
    const drafts = createCallDrafts();
    expect(drafts.add([{ index: 0, id: "x", function: { name: "refund", arguments: "é" } }])).toBe(9);
    expect(drafts.add([])).toBe(0);
    expect(drafts.count()).toBe(1);
  });
});
