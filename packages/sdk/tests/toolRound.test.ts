import { maxToolResultBytes, resultBytesPerCall, toolResultCutNote } from "@usewisp/embed-protocol/toolResult";
import type { ToolCall } from "@usewisp/embed-protocol/turn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { graceMs, startRound, ToolDeclined } from "../src/toolRound.js";
import type { ToolHandler } from "../src/toolRound.js";
import { cancelled, hanging, skipped } from "./helpers/handlers.js";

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
});

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("a round that runs at most five calls at a time", () => {
  it.each([1, 5, 6, 16, 37, 64])("runs %i calls at most five at a time, in call order, each handler once, and answers in call order", async (count) => {
    const started: string[] = [];
    const gates = new Map<string, (value: string) => void>();
    let active = 0;
    let peak = 0;
    const handler: ToolHandler = async (args) => {
      const label = String(args.label);
      started.push(label);
      active += 1;
      peak = Math.max(peak, active);
      const gate = deferred<string>();
      gates.set(label, gate.resolve);
      try {
        return await gate.promise;
      } finally {
        active -= 1;
      }
    };
    const calls = Array.from({ length: count }, (_, index) => toolCall(`c${index}`));
    const round = startRound(calls, new Map([["tool", handler]]), control());
    const released = new Set<string>();
    while (released.size < count) {
      await tick();
      const running = started.filter((label) => !released.has(label));
      expect(running).toHaveLength(Math.min(5, count - released.size));
      for (const label of running.reverse()) {
        released.add(label);
        gates.get(label)?.(`done ${label}`);
      }
    }
    const results = (await round.results) ?? [];
    expect([started, peak]).toEqual([calls.map((call) => call.callID), Math.min(count, 5)]);
    expect(results.map((result) => [result.callID, result.outcome])).toEqual(calls.map((call) => [call.callID, { status: "ok", result: `done ${call.callID}` }]));
  });

  it("cuts each result to its share of the round: 32 KB up to 16 calls, 8 KB in a round of 64", async () => {
    const handler: ToolHandler = () => "r".repeat(20_000);
    const sizes = async (count: number) => {
      const results = (await startRound(Array.from({ length: count }, (_, index) => toolCall(`c${index}`)), new Map([["tool", handler]]), control()).results) ?? [];
      return [...new Set(results.map((result) => [new TextEncoder().encode(JSON.stringify(result.outcome)).byteLength <= resultBytesPerCall(count), "note" in result.outcome].join()))];
    };
    expect(await sizes(16)).toEqual(["true,false"]);
    expect(await sizes(64)).toEqual(["true,true"]);
  });

  it("gives no place to a call with a problem or without a handler", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const calls = [toolCall("p", "tool", { problem: "unknownTool" }), toolCall("m", "missing"), ...["a", "b", "c", "d", "e"].map((callID) => toolCall(callID))];
    const round = startRound(calls, new Map([["tool", hanging(signals)]]), control());
    expect(signals).toHaveLength(5);
    round.cancel();
    await vi.advanceTimersByTimeAsync(graceMs);
    expect((await round.results)?.map((result) => result.outcome.status)).toEqual(["error", "error", "cancelled", "cancelled", "cancelled", "cancelled", "cancelled"]);
  });

  it("runs a queued call with the handler registered when it starts, and answers it unhandled once its tool is unregistered", async () => {
    const gate = deferred<string>();
    const handlers = new Map<string, ToolHandler>([
      ["slow", () => gate.promise],
      ["moved", () => "old handler"],
      ["gone", () => "never"],
    ]);
    const calls = [...["a", "b", "c", "d", "e"].map((callID) => toolCall(callID, "slow")), toolCall("f", "moved"), toolCall("g", "gone")];
    const round = startRound(calls, handlers, control());
    handlers.set("moved", () => "new handler");
    handlers.delete("gone");
    gate.resolve("slow");
    expect((await round.results)?.slice(5).map((result) => result.outcome)).toEqual([
      { status: "ok", result: "new handler" },
      { status: "error", message: "The tool was not run: no handler is registered for it in this page." },
    ]);
  });

  it("starts a queued call's timeout with its handler, not with the round", async () => {
    vi.useFakeTimers();
    const startedAt: number[] = [];
    const after = (ms: number): ToolHandler => () => {
      startedAt.push(Date.now());
      return new Promise((resolve) => setTimeout(() => resolve(ms), ms));
    };
    const calls = [...["a", "b", "c", "d", "e"].map((callID) => toolCall(callID, "slow", { timeoutSeconds: 5 })), toolCall("f", "quick", { timeoutSeconds: 1 })];
    const begin = Date.now();
    const round = startRound(calls, new Map([["slow", after(3_000)], ["quick", after(900)]]), control());
    await vi.advanceTimersByTimeAsync(4_000);
    expect(startedAt.map((at) => at - begin)).toEqual([0, 0, 0, 0, 0, 3_000]);
    expect((await round.results)?.at(-1)?.outcome).toEqual({ status: "ok", result: 900 });
  });

  it("frees the place of a handler that ignores its abort only at its final outcome, so that handler may still run beside five others", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const startedAt: number[] = [];
    const begin = Date.now();
    const ignoring: ToolHandler = (_args, { signal }) => {
      signals.push(signal);
      startedAt.push(Date.now() - begin);
      return new Promise(() => undefined);
    };
    const calls = ["a", "b", "c", "d", "e", "f"].map((callID) => toolCall(callID, "tool", { timeoutSeconds: 1 }));
    const round = startRound(calls, new Map([["tool", ignoring]]), control());
    await vi.advanceTimersByTimeAsync(1_000 + graceMs - 1);
    expect([startedAt, signals.every((signal) => signal.aborted)]).toEqual([[0, 0, 0, 0, 0], true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(startedAt).toEqual([0, 0, 0, 0, 0, 1_000 + graceMs]);
    await vi.advanceTimersByTimeAsync(1_000 + graceMs);
    expect((await round.results)?.map((result) => result.outcome.status)).toEqual(["timed_out", "timed_out", "timed_out", "timed_out", "timed_out", "timed_out"]);
  });
});

describe("a round cancelled while calls wait", () => {
  it("starts no queued handler, answers each not run, cancels the running ones and keeps settled results", async () => {
    vi.useFakeTimers();
    const started: string[] = [];
    const handler: ToolHandler = (args) => {
      started.push(String(args.label));
      if (args.label === "a") {
        return "first";
      }
      return new Promise(() => undefined);
    };
    const round = startRound(["a", "b", "c", "d", "e", "f", "g", "h"].map((callID) => toolCall(callID)), new Map([["tool", handler]]), control());
    await vi.advanceTimersByTimeAsync(10);
    expect(started).toEqual(["a", "b", "c", "d", "e", "f"]);
    round.cancel();
    round.cancel();
    await vi.advanceTimersByTimeAsync(graceMs);
    expect(started).toEqual(["a", "b", "c", "d", "e", "f"]);
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "first" }, cancelled, cancelled, cancelled, cancelled, cancelled, skipped, skipped]);
  });

  it("starts nothing more when it is cancelled before a freed place is filled", async () => {
    vi.useFakeTimers();
    const gate = deferred<string>();
    const started: string[] = [];
    const handler: ToolHandler = (args) => {
      started.push(String(args.label));
      if (args.label === "a") {
        return gate.promise;
      }
      return new Promise(() => undefined);
    };
    const round = startRound(["a", "b", "c", "d", "e", "f"].map((callID) => toolCall(callID)), new Map([["tool", handler]]), control());
    gate.resolve("first");
    round.cancel();
    await vi.advanceTimersByTimeAsync(graceMs);
    expect(started).toEqual(["a", "b", "c", "d", "e"]);
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "first" }, cancelled, cancelled, cancelled, cancelled, skipped]);
  });

  it("stops a queued handler that cancels the round as it starts", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const handler: ToolHandler = (args, { signal }) => {
      if (args.label === "a") {
        return "first";
      }
      signals.push(signal);
      if (args.label === "f") {
        round.cancel();
      }
      return new Promise(() => undefined);
    };
    const round = startRound(["a", "b", "c", "d", "e", "f", "g"].map((callID) => toolCall(callID)), new Map([["tool", handler]]), control());
    await vi.advanceTimersByTimeAsync(graceMs);
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, true, true, true]);
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "first" }, cancelled, cancelled, cancelled, cancelled, cancelled, skipped]);
  });

  it("starts no queued handler once the client closes", async () => {
    vi.useFakeTimers();
    const closing = new AbortController();
    const signals: AbortSignal[] = [];
    const round = startRound(["a", "b", "c", "d", "e", "f"].map((callID) => toolCall(callID, "tool", { timeoutSeconds: 1 })), new Map([["tool", hanging(signals)]]), control(() => false, closing.signal));
    closing.abort();
    expect(await round.results).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(signals).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(0);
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
    expect((await round.results)?.map((result) => result.outcome)).toEqual([{ status: "ok", result: "first" }, skipped]);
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
