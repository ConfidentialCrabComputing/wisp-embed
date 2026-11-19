import { describe, expect, it, vi } from "vitest";
import { RequestFailed } from "../src/transport.js";
import { hanging } from "./helpers/handlers.js";
import { entry, json, record, scripted, sse, started, storedCall, toolCall } from "./helpers/scripted.js";

const roundEnd = { kind: "turn.toolResultsRequired" };
const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const conflict = (error: string) => () => new Response(JSON.stringify({ error }), { status: 409, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });
const staleRound = record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", outstanding: true, calls: [storedCall] })]);

describe("Contextual Updates", () => {
  it("are sent when a Conversation is created, through their own call, and with a message", async () => {
    const { client, bodies, conversation } = scripted([
      () => new Response(JSON.stringify({ conversationID: "c2", createdAt: "x" }), { status: 201, headers: { "content-type": "application/json" } }),
      () => new Response(JSON.stringify({ conversationID: "c3", createdAt: "x" }), { status: 201, headers: { "content-type": "application/json" } }),
      noContent,
      () => sse([started("t1"), ...completed("Seen")]),
      () => sse([started("t2"), ...completed("Plain")]),
    ]);
    expect((await client.createConversation({ contextualUpdates: ["On the invoices page"] })).conversationID).toBe("c2");
    expect((await client.createConversation()).conversationID).toBe("c3");
    expect(await conversation.addContextualUpdate("Selected INV-42")).toBeUndefined();
    expect(await conversation.sendMessage("What is this?", { contextualUpdates: ["Scrolled down"] })).toEqual({ status: "completed", text: "Seen" });
    expect(await conversation.sendMessage("Plain", { contextualUpdates: [] })).toEqual({ status: "completed", text: "Plain" });
    expect(bodies).toEqual([
      JSON.stringify({ contextualUpdates: ["On the invoices page"] }),
      "",
      JSON.stringify({ contextualUpdates: ["Selected INV-42"] }),
      JSON.stringify({ message: { text: "What is this?" }, contextualUpdates: ["Scrolled down"] }),
      JSON.stringify({ message: { text: "Plain" } }),
    ]);
  });

  it("report a refused update as a failed request", async () => {
    const { conversation } = scripted([() => new Response(JSON.stringify({ error: "conversationNotFound" }), { status: 404, headers: { "content-type": "application/json" } })]);
    const refused = conversation.addContextualUpdate("Gone");
    await expect(refused).rejects.toBeInstanceOf(RequestFailed);
    await expect(refused).rejects.toMatchObject({ reason: "requestRejected", httpStatus: 404 });
  });

  it("over 4 KB of UTF-8, empty or more than 10 are refused before any request, and stop nothing that runs", async () => {
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd])]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    void conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    for (const contextualUpdates of [["a".repeat(4_097)], ["é".repeat(2_049)], [""], Array.from({ length: 11 }, () => "x")]) {
      await expect(conversation.sendMessage("Again", { contextualUpdates })).rejects.toThrow(RangeError);
      await expect(client.createConversation({ contextualUpdates })).rejects.toThrow(RangeError);
    }
    await expect(conversation.addContextualUpdate("a".repeat(4_097))).rejects.toThrow(RangeError);
    await expect(conversation.addContextualUpdate("")).rejects.toThrow(RangeError);
    expect(signals[0]?.aborted).toBe(false);
    expect(bodies).toHaveLength(1);
  });

  it("are stored in the order they were called, after a send already running and before a message called after them", async () => {
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => sse([started("t2"), ...completed("Read")]), noContent, () => sse([started("t3"), ...completed("Seen")])]);
    let release: (value: unknown) => void = () => undefined;
    client.registerTool("getBalance", () => new Promise((resolve) => (release = resolve)));
    const first = conversation.sendMessage("Balance?");
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    const updated = conversation.addContextualUpdate("Opened the balance card");
    const second = conversation.sendMessage("What did I open?");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(bodies).toHaveLength(1);
    release({ balance: 42 });
    expect([await first, await updated, await second]).toEqual([{ status: "completed", text: "Read" }, undefined, { status: "completed", text: "Seen" }]);
    expect(bodies.slice(1).map((body) => Object.keys(JSON.parse(body) as object))).toEqual([["toolResults"], ["contextualUpdates"], ["message"]]);
  });

  it("waiting behind a send are dropped, unsent, when the client closes", async () => {
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd])]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    void conversation.sendMessage("Balance?");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const updated = conversation.addContextualUpdate("Too late");
    client.close();
    await expect(updated).rejects.toMatchObject({ reason: "connectionLost" });
    expect(bodies).toHaveLength(1);
  });

  it("keep the texts they were given, whatever the caller changes afterwards", async () => {
    const { bodies, conversation } = scripted([() => sse([started("t1"), ...completed("Seen")])]);
    const contextualUpdates = ["On the invoices page"];
    const sent = conversation.sendMessage("Hi", { contextualUpdates });
    contextualUpdates[0] = "a".repeat(4_097);
    contextualUpdates.push("added later");
    expect(await sent).toEqual({ status: "completed", text: "Seen" });
    expect(JSON.parse(bodies[0] ?? "")).toEqual({ message: { text: "Hi" }, contextualUpdates: ["On the invoices page"] });
  });

  it("ride only with the message, also when it is sent again after closing a stale round", async () => {
    const { bodies, conversation } = scripted([
      conflict("toolResultsRequired"),
      () => json(staleRound),
      () => sse([started("t2"), ...completed("Unknown outcome")]),
      () => sse([started("t3"), ...completed("Answer")]),
    ]);
    expect(await conversation.sendMessage("Again", { contextualUpdates: ["On the refunds page"] })).toEqual({ status: "completed", text: "Answer" });
    const sent = bodies.map((body) => JSON.parse(body || "{}") as Record<string, unknown>);
    expect(sent.map((body) => body.contextualUpdates)).toEqual([["On the refunds page"], undefined, undefined, ["On the refunds page"]]);
    expect(sent[2]).toHaveProperty("toolResults");
  });
});
