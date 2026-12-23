import type { ConversationEvent } from "../src/turnStream.js";
import { describe, expect, it, vi } from "vitest";
import { entry, json, record, scripted, sentMessageID, sse, started, storedCall, toolCall } from "./helpers/scripted.js";

const interrupted = { status: "interrupted", message: "The page running the handler was reloaded, closed or replaced before its result arrived. Whether the action happened is unknown." };

describe("Client Tools in a Conversation", () => {
  it("runs the round's handlers after the stored terminal event and sends one results Turn", async () => {
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]),
      () => sse([started("t2"), { kind: "text.delta", text: "You have 42" }, { kind: "turn.completed" }]),
    ]);
    const handler = vi.fn(async () => ({ balance: 42 }));
    client.registerTool("getBalance", handler);
    const events: ConversationEvent[] = [];
    expect(await conversation.sendMessage("Balance?", { onEvent: (event) => events.push(event) })).toEqual({ status: "completed", text: "You have 42" });
    expect(handler).toHaveBeenCalledWith({ currency: "EUR" }, { signal: expect.any(AbortSignal) });
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] } });
    expect(events.map((event) => event.kind)).toEqual(["turn.sending", "turn.started", "tool.call", "turn.toolResultsRequired", "tool.results", "turn.sending", "turn.started", "text.delta", "turn.completed"]);
    expect(events.find((event) => event.kind === "tool.results")).toEqual({ kind: "tool.results", turnID: "t1", results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] });
  });

  it("treats the end of a round without any call as a protocol error", async () => {
    const { conversation } = scripted([() => sse([started("t1"), { kind: "turn.toolResultsRequired" }])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "protocolError", endedBy: "service" });
  });

  it("closes a round recovered from history after a lost stream as interrupted, after the read, without running its handler", async () => {
    const lost = () => sse([started("t1")]);
    const history = (outstanding: boolean) => () =>
      json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding, messageID: sentMessageID(0) })]));
    const handler = vi.fn(() => "done");
    const recovered = scripted([lost, history(true), () => sse([started("t2"), { kind: "text.delta", text: "Noted" }, { kind: "turn.completed" }])]);
    recovered.client.registerTool("getBalance", handler);
    const events: ConversationEvent[] = [];
    expect(await recovered.conversation.sendMessage("Hi", { onEvent: (event) => events.push(event) })).toEqual({ status: "completed", text: "Noted" });
    expect(events.find((event) => event.kind === "tool.results")).toMatchObject({ turnID: "t1", recovered: true });
    expect(handler).not.toHaveBeenCalled();
    expect(JSON.parse(recovered.bodies[2] ?? "")).toEqual({ toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: interrupted }] } });
    expect([new Set([sentMessageID(0), sentMessageID(1)]).size, sentMessageID(0) === sentMessageID(-1)]).toEqual([2, false]);
    const answered = scripted([lost, history(false)]);
    answered.client.registerTool("getBalance", handler);
    expect(await answered.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "interrupted", endedBy: "service" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("runs the handlers of a round the live answer to a recovered round ends on", async () => {
    const lost = () => sse([started("t1")]);
    const history = () =>
      json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true, messageID: sentMessageID(0) })]));
    const handler = vi.fn(() => ({ balance: 42 }));
    const { client, bodies, conversation } = scripted([lost, history, () => sse([started("t2"), toolCall, { kind: "turn.toolResultsRequired" }]), () => sse([started("t3"), { kind: "text.delta", text: "You have 42" }, { kind: "turn.completed" }])]);
    client.registerTool("getBalance", handler);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "You have 42" });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(JSON.parse(bodies[3] ?? "")).toMatchObject({ toolResults: { turnID: "t2", results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] } });
  });

  it("recovers a results Turn from its terminal entry, past the results that opened it", async () => {
    const entries = () => [
      entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }),
      entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false, messageID: sentMessageID(0) }),
      entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "ok", result: 1 } }], messageID: sentMessageID(1) }),
      entry(4, "t2", { kind: "assistantMessage", text: "Done", messageID: sentMessageID(1) }),
    ];
    const { client, conversation } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), () => sse([started("t2")]), () => json(record(entries()))]);
    client.registerTool("getBalance", () => 1);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Done" });
  });

  it("stops waiting for handlers when the client closes, sending nothing more", async () => {
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }])]);
    let entered: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (entered = resolve));
    client.registerTool("getBalance", () => {
      entered();
      return new Promise(() => undefined);
    });
    const outcome = conversation.sendMessage("Hi");
    await running;
    client.close();
    expect(await outcome).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(bodies).toHaveLength(1);
  });
});
