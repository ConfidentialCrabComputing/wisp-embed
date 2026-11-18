import { maxToolResultBytes, toolResultCutNote } from "@wisp-embed/protocol/toolResult";
import type { ToolCall } from "@wisp-embed/protocol/turn";
import { describe, expect, it, vi } from "vitest";
import { runTools } from "../src/toolRound.js";
import type { ToolHandler } from "../src/toolRound.js";

const live = new AbortController().signal;

function toolCall(callID: string, name = "tool", extra: Partial<ToolCall> = {}): ToolCall {
  return { callID, name, arguments: { label: callID }, ...extra };
}

async function outcomes(calls: ToolCall[], handlers: Record<string, ToolHandler>): Promise<unknown[]> {
  return ((await runTools(calls, new Map(Object.entries(handlers)), live)) ?? []).map((result) => result.outcome);
}

describe("running a round of Client Tools", () => {
  it("turns a returned value into an ok result and a throw into an error result", async () => {
    const handlers: Record<string, ToolHandler> = {
      value: async (args) => ({ echoed: args }),
      nothing: () => undefined,
      thrown: () => {
        throw new Error("Card declined");
      },
      rejected: async () => Promise.reject(new Error("Network down")),
      text: () => {
        throw "plain text";
      },
      other: () => {
        throw { code: 7 };
      },
      cyclic: () => {
        const cycle: Record<string, unknown> = {};
        cycle.self = cycle;
        return cycle;
      },
      big: () => BigInt(1),
      deep: () => {
        let nested: unknown = 1;
        for (let level = 0; level < 65; level += 1) {
          nested = [nested];
        }
        return nested;
      },
    };
    expect(await outcomes(Object.keys(handlers).map((name) => toolCall(name, name)), handlers)).toEqual([
      { status: "ok", result: { echoed: { label: "value" } } },
      { status: "ok", result: null },
      { status: "error", message: "Card declined" },
      { status: "error", message: "Network down" },
      { status: "error", message: "plain text" },
      { status: "error", message: "The tool failed." },
      { status: "error", message: "The tool's result could not be serialized as JSON." },
      { status: "error", message: "The tool's result could not be serialized as JSON." },
      { status: "error", message: "The tool's result is nested more than 64 levels deep." },
    ]);
  });

  it("never runs a handler for a call with a problem or without a registered handler", async () => {
    const handler = vi.fn(() => "ran");
    const calls = [
      toolCall("a", "tool", { problem: "malformedArguments", arguments: {} }),
      toolCall("b", "tool", { problem: "unknownTool", arguments: {} }),
      toolCall("c", "missing"),
      toolCall("d", "tool", { problem: "invalidArguments", violations: ["/currency must be string", "/ must have required property 'amount'"] }),
      toolCall("e", "tool", { problem: "invalidArguments" }),
    ];
    expect(await outcomes(calls, { tool: handler })).toEqual([
      { status: "error", message: "The tool was not run: its arguments were not a JSON object." },
      { status: "error", message: "The tool was not run: no tool of this name is defined." },
      { status: "error", message: "The tool was not run: no handler is registered for it in this page." },
      { status: "error", message: "The tool was not run: its arguments do not match its parameters. /currency must be string; / must have required property 'amount'." },
      { status: "error", message: "The tool was not run: its arguments do not match its parameters." },
    ]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("runs every handler at once and returns the results in call order", async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const handler: ToolHandler = async (args) => {
      order.push(String(args.label));
      if (order.length === 3) {
        release();
      }
      await gate;
      if (args.label === "first") {
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      return args.label;
    };
    const results = await runTools([toolCall("first"), toolCall("second"), toolCall("third")], new Map([["tool", handler]]), live);
    expect(order).toEqual(["first", "second", "third"]);
    expect(results?.map((result) => [result.callID, result.outcome])).toEqual([
      ["first", { status: "ok", result: "first" }],
      ["second", { status: "ok", result: "second" }],
      ["third", { status: "ok", result: "third" }],
    ]);
  });

  it("cuts each result to 32 KB with the note", async () => {
    const [outcome] = await outcomes([toolCall("a")], { tool: () => "z".repeat(50_000) });
    expect(outcome).toMatchObject({ status: "ok", note: toolResultCutNote });
    expect(new TextEncoder().encode(JSON.stringify(outcome)).byteLength).toBeLessThanOrEqual(maxToolResultBytes);
  });

  it("gives handlers the arguments and the signal, and stops waiting when it aborts", async () => {
    const controller = new AbortController();
    const seen: AbortSignal[] = [];
    const hanging: ToolHandler = (_args, { signal }) => {
      seen.push(signal);
      return new Promise(() => undefined);
    };
    const running = runTools([toolCall("a")], new Map([["tool", hanging]]), controller.signal);
    controller.abort();
    expect(await running).toBeUndefined();
    expect(seen[0]?.aborted).toBe(true);
    expect(await runTools([toolCall("a")], new Map([["tool", hanging]]), controller.signal)).toBeUndefined();
  });

  it("starts no further handler once the wait was aborted by an earlier one", async () => {
    const controller = new AbortController();
    const later = vi.fn();
    const handlers = new Map<string, ToolHandler>([
      [
        "stops",
        () => {
          controller.abort();
          return "stopped";
        },
      ],
      ["later", later],
    ]);
    expect(await runTools([toolCall("a", "stops"), toolCall("b", "later")], handlers, controller.signal)).toBeUndefined();
    expect(later).not.toHaveBeenCalled();
  });
});
