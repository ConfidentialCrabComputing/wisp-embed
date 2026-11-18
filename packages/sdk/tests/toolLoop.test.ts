import type { TurnEvent } from "@wisp-embed/protocol/turn";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";

const opened: AssistantClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

type Answer = (body: string) => Response;

function sse(events: Record<string, unknown>[]): Response {
  const text = events.map((event, index) => `id: ${index + 1}\ndata: ${JSON.stringify({ seq: index + 1, ...event })}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
}

const started = (turnID: string) => ({ kind: "turn.started", turnID, expiresAt: "2099-01-01T00:00:00.000Z" });
const toolCall = { kind: "tool.call", callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
const storedCall = { callID: "c1", name: "getBalance", arguments: { currency: "EUR" } };
const entry = (sequence: number, turnID: string, rest: Record<string, unknown>) => ({ sequence, turnID, createdAt: "2026-11-18T12:00:00.000Z", ...rest });
const record = (entries: unknown[]) => ({ conversationID: "c", title: "t", createdAt: "x", lastMessageAt: "x", openTurn: null, entries });

function scripted(answers: Answer[]) {
  const bodies: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async (_input, init) => {
    bodies.push(String(init?.body ?? ""));
    const answer = answers.shift();
    if (!answer) {
      throw new Error("unexpected request");
    }
    return answer(String(init?.body ?? ""));
  });
  const client = createAssistantClient({ serviceURL: "https://embed.example", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), fetch: fetcher });
  opened.push(client);
  return { client, bodies, conversation: client.openConversation("c") };
}

describe("Client Tools in a Conversation", () => {
  it("runs the round's handlers after the stored terminal event and sends one results Turn", async () => {
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]),
      () => sse([started("t2"), { kind: "text.delta", text: "You have 42" }, { kind: "turn.completed" }]),
    ]);
    const handler = vi.fn(async () => ({ balance: 42 }));
    client.registerTool("getBalance", handler);
    const events: TurnEvent[] = [];
    expect(await conversation.sendMessage("Balance?", { onEvent: (event) => events.push(event) })).toEqual({ status: "completed", text: "You have 42" });
    expect(handler).toHaveBeenCalledWith({ currency: "EUR" }, { signal: expect.any(AbortSignal) });
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] } });
    expect(events.map((event) => event.kind)).toEqual(["turn.started", "tool.call", "turn.toolResultsRequired", "turn.started", "text.delta", "turn.completed"]);
  });

  it("treats the end of a round without any call as a protocol error", async () => {
    const { conversation } = scripted([() => sse([started("t1"), { kind: "turn.toolResultsRequired" }])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "protocolError" });
  });

  it("recovers a round from history after a lost stream and runs it only while it is outstanding", async () => {
    const lost = () => sse([started("t1")]);
    const history = (outstanding: boolean) => () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding })]));
    const handler = vi.fn(() => "done");
    const recovered = scripted([lost, history(true), () => sse([started("t2"), { kind: "turn.completed" }])]);
    recovered.client.registerTool("getBalance", handler);
    expect(await recovered.conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "" });
    expect(handler).toHaveBeenCalledTimes(1);
    const answered = scripted([lost, history(false)]);
    answered.client.registerTool("getBalance", handler);
    expect(await answered.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "connectionLost" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("recovers a results Turn from its terminal entry, past the results that opened it", async () => {
    const entries = [
      entry(1, "t1", { kind: "endUserMessage", text: "Hi" }),
      entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: false }),
      entry(3, "t2", { kind: "toolResults", results: [{ callID: "c1", outcome: { status: "ok", result: 1 } }] }),
      entry(4, "t2", { kind: "assistantMessage", text: "Done" }),
    ];
    const { client, conversation } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), () => sse([started("t2")]), () => json(record(entries))]);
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
    expect(await outcome).toEqual({ status: "failed", reason: "connectionLost" });
    expect(bodies).toHaveLength(1);
  });
});
