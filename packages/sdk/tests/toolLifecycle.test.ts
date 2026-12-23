import { afterEach, describe, expect, it, vi } from "vitest";
import { graceMs } from "../src/toolRound.js";
import { cancelled, hanging, skipped } from "./helpers/handlers.js";
import { entry, json, record, scripted, sse, started, storedCall, toolCall } from "./helpers/scripted.js";
import { advance } from "./helpers/realTime.js";

const roundEnd = { kind: "turn.toolResultsRequired" };
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const interrupted = { status: "interrupted", message: "The page running the handler was reloaded, closed or replaced before its result arrived. Whether the action happened is unknown." };
const notRun = { status: "error", message: "The tool was not run: the page was closing calls an earlier page left open." };
const conflict = (error: string) => () => new Response(JSON.stringify({ error }), { status: 409, headers: { "content-type": "application/json" } });
const staleRound = record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", outstanding: true, calls: [storedCall, { callID: "c2", name: "gone", arguments: {}, problem: "unknownTool" }] })]);

afterEach(() => {
  vi.useRealTimers();
});

describe("a new message while a round runs", () => {
  it("cancels the round's handlers, sends their results first, then the message", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, roundEnd]),
      () => sse([started("t2"), ...completed("Stopped")]),
      () => sse([started("t3"), ...completed("Answer to B")]),
    ]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const second = conversation.sendMessage("B");
    expect(signals[0]?.aborted).toBe(true);
    await advance(graceMs);
    expect([await first, await second]).toEqual([
      { status: "completed", text: "Stopped" },
      { status: "completed", text: "Answer to B" },
    ]);
    expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([{ message: { text: "A" } }, { toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: cancelled }] } }, { message: { text: "B" } }]);
  });

  it("answers any later round of the superseded chain not run at once, without running a handler", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, roundEnd]),
      () => sse([started("t2"), { ...toolCall, callID: "c2" }, roundEnd]),
      () => sse([started("t3"), ...completed("Stopped")]),
      () => sse([started("t4"), ...completed("Answer to B")]),
    ]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const second = conversation.sendMessage("B");
    await advance(graceMs);
    expect([await first, await second]).toEqual([
      { status: "completed", text: "Stopped" },
      { status: "completed", text: "Answer to B" },
    ]);
    expect(signals).toHaveLength(1);
    expect(JSON.parse(bodies[2] ?? "")).toEqual({ toolResults: { turnID: "t2", results: [{ callID: "c2", outcome: skipped }] } });
  });

  it("sends nothing more when a handler returns after its grace", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => sse([started("t2"), ...completed("Stopped")]), () => sse([started("t3"), ...completed("B")])]);
    let release: (value: string) => void = () => undefined;
    client.registerTool("getBalance", () => new Promise<string>((resolve) => (release = resolve)));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    const second = conversation.sendMessage("B");
    await advance(graceMs + 1);
    await Promise.all([first, second]);
    release("too late");
    await advance(10);
    expect(bodies).toHaveLength(3);
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: cancelled }] } });
  });

  it("keeps the order of messages sent from a handler's abort listener", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, roundEnd]),
      () => sse([started("t2"), ...completed("Stopped")]),
      () => sse([started("t3"), ...completed("B")]),
      () => sse([started("t4"), ...completed("C")]),
    ]);
    const sent: Promise<unknown>[] = [];
    client.registerTool("getBalance", (_args, { signal }) => {
      signal.addEventListener("abort", () => sent.push(conversation.sendMessage("C")));
      return new Promise(() => undefined);
    });
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    sent.push(conversation.sendMessage("B"));
    await advance(graceMs);
    await Promise.all([first, ...sent]);
    expect(bodies.map((body) => JSON.parse(body) as { message?: { text: string } }).map((body) => body.message?.text ?? "results")).toEqual(["A", "results", "B", "C"]);
  });

  it("still lets a later message stop the round after a send whose signal was already aborted", async () => {
    vi.useFakeTimers();
    const { client, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => sse([started("t2"), ...completed("Stopped")]), () => sse([started("t3"), ...completed("C")])]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(await conversation.sendMessage("B", { signal: AbortSignal.abort() })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(signals[0]?.aborted).toBe(false);
    const third = conversation.sendMessage("C");
    expect(signals[0]?.aborted).toBe(true);
    await advance(graceMs);
    expect([await first, await third]).toEqual([
      { status: "completed", text: "Stopped" },
      { status: "completed", text: "C" },
    ]);
  });

  it("supersedes nothing when its own signal was already aborted", async () => {
    const { client, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => sse([started("t2"), ...completed("Done")])]);
    let release: (value: string) => void = () => undefined;
    const handler = vi.fn(() => new Promise<string>((resolve) => (release = resolve)));
    client.registerTool("getBalance", handler);
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(handler).toHaveBeenCalled());
    expect(await conversation.sendMessage("B", { signal: AbortSignal.abort() })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    release("balance");
    expect(await first).toEqual({ status: "completed", text: "Done" });
  });
});

describe("opening a Conversation left with outstanding calls", () => {
  it("closes them as interrupted without running a handler, and returns the history read again", async () => {
    const after = record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })]);
    const { client, bodies, conversation } = scripted([() => json(staleRound), () => json(staleRound), () => sse([started("t2"), ...completed("Unknown outcome")]), () => json(after)]);
    const handler = vi.fn();
    client.registerTool("getBalance", handler);
    expect(await conversation.read()).toEqual(after);
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(bodies[2] ?? "")).toEqual({
      toolResults: {
        turnID: "t1",
        results: [
          { callID: "c1", outcome: interrupted },
          { callID: "c2", outcome: { status: "error", message: "The tool was not run: no tool of this name is defined." } },
        ],
      },
    });
  });

  it("leaves a round alone while its results Turn is open, or while this client is running it", async () => {
    const answered = { ...record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", outstanding: false, calls: [storedCall] }), entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "ok", result: 1 } }] })]), runningMessageID: "00000000-0000-4000-8000-0000000000aa" };
    const open = scripted([() => json(answered)]);
    expect(await open.conversation.read()).toEqual(answered);
    const signals: AbortSignal[] = [];
    const running = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => json(staleRound)]);
    running.client.registerTool("getBalance", hanging(signals));
    void running.conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    expect(await running.conversation.read()).toEqual(staleRound);
    expect(running.bodies).toHaveLength(2);
  });

  it("declines, without running a handler, a round the model answers the interrupted calls with", async () => {
    const after = record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })]);
    const { client, bodies, conversation } = scripted([
      () => json(staleRound),
      () => json(staleRound),
      () => sse([started("t2"), { ...toolCall, callID: "c9" }, roundEnd]),
      () => sse([started("t3"), ...completed("I will check later")]),
      () => json(after),
    ]);
    const handler = vi.fn();
    client.registerTool("getBalance", handler);
    expect(await conversation.read()).toEqual(after);
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(bodies[3] ?? "")).toEqual({ toolResults: { turnID: "t2", results: [{ callID: "c9", outcome: notRun }] } });
  });

  it("reports a refused closure instead of sending the message again, and stops when its caller aborts", async () => {
    const refused = scripted([conflict("toolResultsRequired"), () => json(staleRound), conflict("toolResultsMismatch")]);
    expect(await refused.conversation.sendMessage("Again")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code: "toolResultsMismatch" });
    expect(refused.bodies).toHaveLength(3);
    const controller = new AbortController();
    const aborted = scripted([
      conflict("toolResultsRequired"),
      () => {
        controller.abort();
        return json(staleRound);
      },
    ]);
    expect(await aborted.conversation.sendMessage("Again", { signal: controller.signal })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(aborted.bodies).toHaveLength(2);
  });

  it("reports a failed history read or an unsent closure instead of sending the message again", async () => {
    const unreadable = scripted([conflict("toolResultsRequired"), () => new Response("busy", { status: 503 })]);
    expect(await unreadable.conversation.sendMessage("Again")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 503 });
    const unsent = scripted([conflict("toolResultsRequired"), () => json(staleRound), () => new Response("busy", { status: 503 })]);
    expect(await unsent.conversation.sendMessage("Again")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 503 });
    expect(unsent.bodies).toHaveLength(3);
  });

  it("reports a refusal met later in the closure chain instead of sending the message again", async () => {
    for (const code of ["toolResultsMismatch", "turnInProgress"]) {
      const { bodies, conversation } = scripted([conflict("toolResultsRequired"), () => json(staleRound), () => sse([started("t2"), { ...toolCall, callID: "c9" }, roundEnd]), conflict(code)]);
      expect(await conversation.sendMessage("Again")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code });
      expect(bodies).toHaveLength(4);
    }
  });

  it("lets the caller's onEvent see the closure Turn it caused", async () => {
    const { conversation } = scripted([conflict("toolResultsRequired"), () => json(staleRound), () => sse([started("t2"), ...completed("Unknown outcome")]), () => sse([started("t3"), ...completed("Answer")])]);
    const texts: string[] = [];
    await conversation.sendMessage("Again", {
      onEvent: (event) => {
        if (event.kind === "text.delta") {
          texts.push(event.text);
        }
      },
    });
    expect(texts).toEqual(["Unknown outcome", "Answer"]);
  });

  it("treats a round as this client's from its Turn's start, so read() never waits for this client's own Turn", async () => {
    const encoder = new TextEncoder();
    let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
    const frame = (seq: number, event: Record<string, unknown>) => encoder.encode(`id: ${seq}\ndata: ${JSON.stringify({ seq, ...event })}\n\n`);
    const { client, bodies, conversation } = scripted([
      () => {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            stream = controller;
            controller.enqueue(frame(1, started("t1")));
          },
        });
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
      () => json(staleRound),
      () => sse([started("t2"), ...completed("Done")]),
    ]);
    client.registerTool("getBalance", () => "balance");
    const sent = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(stream).toBeDefined());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await conversation.read()).toEqual(staleRound);
    stream?.enqueue(frame(2, toolCall));
    stream?.enqueue(frame(3, roundEnd));
    stream?.close();
    expect(await sent).toEqual({ status: "completed", text: "Done" });
    expect(bodies.map((body) => body.slice(0, 15))).toEqual(['{"message":{"te', "", '{"toolResults":']);
  });

  it("closes them before a message the service refused because of them, then sends the message again", async () => {
    const { bodies, conversation } = scripted([
      conflict("toolResultsRequired"),
      () => json(staleRound),
      () => sse([started("t2"), ...completed("Unknown outcome")]),
      () => sse([started("t3"), ...completed("Answer")]),
    ]);
    expect(await conversation.sendMessage("Again")).toEqual({ status: "completed", text: "Answer" });
    expect(bodies.map((body) => body.slice(0, 15))).toEqual(['{"message":{"te', "", '{"toolResults":', '{"message":{"te']);
  });
});

describe("a round another page closed first", () => {
  it("stops at the refusal of its results with its code, and sends nothing again", async () => {
    for (const code of ["toolResultsMismatch", "turnInProgress"]) {
      const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), conflict(code)]);
      client.registerTool("getBalance", () => "late result");
      expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code });
      expect(bodies).toHaveLength(2);
    }
  });
});
