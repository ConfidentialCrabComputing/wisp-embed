import { maxToolResultBytes, toolResultCutNote } from "@usewisp/embed-protocol/toolResult";
import type { ToolCall } from "@usewisp/embed-protocol/turn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graceMs, startRound, ToolDeclined } from "../src/toolRound.js";
import type { ToolHandler } from "../src/toolRound.js";
import { cancelled, hanging } from "./helpers/handlers.js";

const timedOut = { status: "timed_out", message: "The handler did not finish within its timeout and was stopped. Whether the action happened is unknown." };

afterEach(() => {
  vi.useRealTimers();
});

function toolCall(callID: string, name = "tool", extra: Partial<ToolCall> = {}): ToolCall {
  return { callID, name, arguments: { label: callID }, ...extra };
}

function control(superseded = () => false, closing = new AbortController().signal) {
  return { closing, superseded };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function outcomes(calls: ToolCall[], handlers: Record<string, ToolHandler>): Promise<unknown[]> {
  return ((await startRound(calls, new Map(Object.entries(handlers)), control()).results) ?? []).map((result) => result.outcome);
}

describe("a round of Client Tools", () => {
  it("turns a returned value into an ok result, a throw into an error result and a thrown ToolDeclined into a declined one", async () => {
    const handlers: Record<string, ToolHandler> = {
      value: async (args) => ({ echoed: args }),
      nothing: () => undefined,
      thrown: () => {
        throw new Error("Card declined");
      },
      text: () => {
        throw "plain text";
      },
      other: () => {
        throw { code: 7 };
      },
      refused: () => {
        throw new ToolDeclined();
      },
      refusedWithReason: async () => {
        throw new ToolDeclined("The End User chose to keep the old address.");
      },
      big: () => BigInt(1),
      deep: () => JSON.parse(`${"[".repeat(65)}1${"]".repeat(65)}`) as unknown,
    };
    expect(await outcomes(Object.keys(handlers).map((name) => toolCall(name, name)), handlers)).toEqual([
      { status: "ok", result: { echoed: { label: "value" } } },
      { status: "ok", result: null },
      { status: "error", message: "Card declined" },
      { status: "error", message: "plain text" },
      { status: "error", message: "The tool failed." },
      { status: "declined", message: "The End User declined the confirmation card. Nothing was saved." },
      { status: "declined", message: "The End User chose to keep the old address." },
      { status: "error", message: "The tool's result could not be serialized as JSON." },
      { status: "error", message: "The tool's result is nested more than 64 levels deep." },
    ]);
  });

  it("never runs a handler for a call with a problem or without a registered handler, and cuts results to 32 KB", async () => {
    const handler = vi.fn(() => "z".repeat(50_000));
    const calls = [
      toolCall("a", "tool", { problem: "malformedArguments", arguments: {} }),
      toolCall("b", "tool", { problem: "invalidArguments", violations: ["/currency must be string"] }),
      toolCall("c", "missing"),
      toolCall("d", "tool"),
    ];
    const [malformed, invalid, missing, cut] = await outcomes(calls, { tool: handler });
    expect([malformed, invalid, missing]).toEqual([
      { status: "error", message: "The tool was not run: its arguments were not a JSON object." },
      { status: "error", message: "The tool was not run: its arguments do not match its parameters. /currency must be string." },
      { status: "error", message: "The tool was not run: no handler is registered for it in this page." },
    ]);
    expect(cut).toMatchObject({ status: "ok", note: toolResultCutNote });
    expect(new TextEncoder().encode(JSON.stringify(cut)).byteLength).toBeLessThanOrEqual(maxToolResultBytes);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("runs every handler at once and returns the results in call order", async () => {
    const started: string[] = [];
    const gate = deferred<undefined>();
    const handler: ToolHandler = async (args) => {
      started.push(String(args.label));
      await gate.promise;
      return args.label;
    };
    const round = startRound([toolCall("first"), toolCall("second")], new Map([["tool", handler]]), control());
    expect(started).toEqual(["first", "second"]);
    gate.resolve(undefined);
    expect((await round.results)?.map((result) => [result.callID, result.outcome])).toEqual([
      ["first", { status: "ok", result: "first" }],
      ["second", { status: "ok", result: "second" }],
    ]);
  });
});

describe("a handler that runs past its timeout", () => {
  it("is aborted at its deadline and becomes timed_out when nothing returns within the grace", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const round = startRound([toolCall("a", "tool", { timeoutSeconds: 1 })], new Map([["tool", hanging(signals)]]), control());
    await vi.advanceTimersByTimeAsync(999);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(graceMs);
    expect((await round.results)?.[0]?.outcome).toEqual(timedOut);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a value returned within the grace, and refuses a later value or a throw after the stop", async () => {
    vi.useFakeTimers();
    const inGrace = deferred<string>();
    const afterGrace = deferred<string>();
    const thrown = deferred<string>();
    const handlers = new Map<string, ToolHandler>([
      ["inGrace", () => inGrace.promise],
      ["afterGrace", () => afterGrace.promise],
      ["thrown", () => thrown.promise],
    ]);
    const calls = ["inGrace", "afterGrace", "thrown"].map((name) => toolCall(name, name, { timeoutSeconds: 1 }));
    const round = startRound(calls, handlers, control());
    await vi.advanceTimersByTimeAsync(1_000 + graceMs - 1);
    inGrace.resolve("done in time");
    thrown.reject(new Error("aborted"));
    await vi.advanceTimersByTimeAsync(1);
    afterGrace.resolve("too late");
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "done in time" }, timedOut, timedOut]);
  });

  it("keeps a real value that arrives before any stop, even past the deadline while the browser has not woken its timer", async () => {
    vi.useFakeTimers();
    const late = deferred<string>();
    const signals: AbortSignal[] = [];
    const handler: ToolHandler = (_args, { signal }) => {
      signals.push(signal);
      return late.promise;
    };
    const round = startRound([toolCall("a", "tool", { timeoutSeconds: 1 })], new Map([["tool", handler]]), control());
    vi.setSystemTime(Date.now() + 1_000 + graceMs + 1);
    late.resolve("finished, late");
    expect((await round.results)?.[0]?.outcome).toEqual({ status: "ok", result: "finished, late" });
    expect([signals[0]?.aborted, vi.getTimerCount()]).toEqual([false, 0]);
  });

  it("stops a call when the browser wakes its timer late, and counts the grace from that stop", async () => {
    vi.useFakeTimers();
    const kept = deferred<string>();
    const signals: AbortSignal[] = [];
    const handlers = new Map<string, ToolHandler>([
      [
        "kept",
        (_args, { signal }) => {
          signals.push(signal);
          return kept.promise;
        },
      ],
      ["silent", hanging(signals)],
    ]);
    const round = startRound([toolCall("a", "kept", { timeoutSeconds: 1 }), toolCall("b", "silent", { timeoutSeconds: 1 })], handlers, control());
    vi.setSystemTime(Date.now() + 5_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    await vi.advanceTimersByTimeAsync(graceMs - 1);
    kept.resolve("in the grace of the late stop");
    await vi.advanceTimersByTimeAsync(1);
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "in the grace of the late stop" }, timedOut]);
  });

  it("keeps the result of a call that settled before a sibling timed out", async () => {
    vi.useFakeTimers();
    const handlers = new Map<string, ToolHandler>([
      ["quick", async () => "quick"],
      ["silent", hanging([])],
    ]);
    const round = startRound([toolCall("a", "quick", { timeoutSeconds: 1 }), toolCall("b", "silent", { timeoutSeconds: 1 })], handlers, control());
    await vi.advanceTimersByTimeAsync(1_000 + graceMs);
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "quick" }, timedOut]);
  });

  it("waits again when its timer wakes before the deadline", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    startRound([toolCall("a", "tool", { timeoutSeconds: 2 })], new Map([["tool", hanging(signals)]]), control());
    vi.setSystemTime(Date.now() - 1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe("a round cancelled by a newer message", () => {
  it("keeps results that already settled, keeps a value returned within the grace, and cancels the rest", async () => {
    vi.useFakeTimers();
    const inGrace = deferred<string>();
    const stuck = deferred<string>();
    const handlers = new Map<string, ToolHandler>([
      ["quick", async () => "settled before"],
      ["inGrace", () => inGrace.promise],
      ["stuck", () => stuck.promise],
    ]);
    const round = startRound(["quick", "inGrace", "stuck"].map((name) => toolCall(name, name)), handlers, control());
    await vi.advanceTimersByTimeAsync(10);
    round.cancel();
    await vi.advanceTimersByTimeAsync(graceMs / 2);
    round.cancel();
    inGrace.resolve("finished during the grace");
    await vi.advanceTimersByTimeAsync(graceMs / 2);
    stuck.resolve("ignored");
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "settled before" }, { status: "ok", result: "finished during the grace" }, cancelled]);
  });

  it("keeps the first reason when a timeout and a cancellation overlap", async () => {
    vi.useFakeTimers();
    const round = startRound([toolCall("a", "tool", { timeoutSeconds: 1 })], new Map([["tool", () => new Promise(() => undefined)]]), control());
    round.cancel();
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await round.results)?.[0]?.outcome).toEqual(cancelled);
  });

  it("starts no handler once its chain is superseded, even by an earlier handler of the same round", async () => {
    let superseded = false;
    const later = vi.fn();
    const handlers = new Map<string, ToolHandler>([
      [
        "first",
        () => {
          superseded = true;
          return "first";
        },
      ],
      ["later", later],
    ]);
    const round = startRound([toolCall("a", "first"), toolCall("b", "later")], handlers, control(() => superseded));
    expect(later).not.toHaveBeenCalled();
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "first" }, cancelled]);
  });
});

describe("a round whose client closes", () => {
  it("leaves no timer behind when a handler closes the client while it is being stopped", async () => {
    vi.useFakeTimers();
    const closing = new AbortController();
    const handler: ToolHandler = (_args, { signal }) => {
      signal.addEventListener("abort", () => closing.abort());
      return new Promise(() => undefined);
    };
    const round = startRound([toolCall("a")], new Map([["tool", handler]]), control(() => false, closing.signal));
    round.cancel();
    expect(await round.results).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("resolves at once with nothing to send, and starts or keeps nothing", async () => {
    vi.useFakeTimers();
    const closing = new AbortController();
    const signals: AbortSignal[] = [];
    const round = startRound([toolCall("a")], new Map([["tool", hanging(signals)]]), control(() => false, closing.signal));
    closing.abort();
    expect(await round.results).toBeUndefined();
    expect([signals[0]?.aborted, vi.getTimerCount()]).toEqual([true, 0]);
    const later = vi.fn();
    expect(await startRound([toolCall("b")], new Map([["tool", later]]), control(() => false, closing.signal)).results).toBeUndefined();
    expect(later).not.toHaveBeenCalled();
  });
});
