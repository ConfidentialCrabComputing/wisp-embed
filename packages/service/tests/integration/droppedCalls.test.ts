import type { ConversationEvent } from "@usewisp/embed-sdk/turnStream";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { startStack, tokenSource } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, lastQuestion, requestBodies, textReply, toolCallReply, toolContents, transcript } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

let stack: Stack;
const pages: AssistantClient[] = [];

beforeEach(async () => {
  stack = await startStack();
  const tools = clientTools.map((tool) => {
    if (tool.name === "createPaymentLink") {
      return { ...tool, timeoutSeconds: 1 };
    }
    return tool;
  });
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools: tools }) });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const page of pages.splice(0)) {
    page.close();
  }
  await stack.close();
});

function anotherPage(): AssistantClient {
  const page = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID: stack.assistant.assistantID, getSessionToken: tokenSource(stack.service.url, stack.key, stack.assistant.assistantID) });
  pages.push(page);
  return page;
}

function scriptedModel(name: string): (request: ChatRequest) => ReturnType<typeof textReply> {
  return (request) => {
    if (request.messages.at(-1)?.role === "tool") {
      return textReply(`Read: ${toolContents(request).at(-1) ?? ""}`);
    }
    if (lastQuestion(request) === "Do it") {
      return toolCallReply([{ callID: "c1", name, parts: [JSON.stringify({ currency: "EUR", amount: 5 })] }]);
    }
    return textReply(`Answer to ${lastQuestion(request)}`);
  };
}

function waitingHandler(): { handler: (args: unknown, context: { signal: AbortSignal }) => Promise<unknown>; signals: AbortSignal[] } {
  const signals: AbortSignal[] = [];
  return {
    signals,
    handler: (_args, { signal }) => {
      signals.push(signal);
      return new Promise(() => undefined);
    },
  };
}

describe("a Client Tool call that ends without its normal result", () => {
  it("is cancelled by a new message: the model reads cancelled before the message", async () => {
    stack.fake.set({ responder: scriptedModel("getBalance") });
    const { handler, signals } = waitingHandler();
    stack.client.registerTool("getBalance", handler);
    const first = stack.conversation.sendMessage("Do it");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const second = stack.conversation.sendMessage("Something else");
    expect(signals[0]?.aborted).toBe(true);
    expect(await first).toMatchObject({ status: "completed", text: expect.stringContaining('"status":"cancelled"') });
    expect(await second).toEqual({ status: "completed", text: "Answer to Something else" });
    const [, closing, message] = requestBodies(stack.fake);
    expect(JSON.parse(toolContents(closing).at(-1) ?? "")).toEqual({ status: "cancelled", message: "The End User sent a new message, so the handler was stopped. Whether the action happened is unknown." });
    expect(transcript(message).at(-1)).toEqual({ role: "user", content: "Something else" });
    expect(message?.messages[0]?.content).toContain('`"status": "cancelled"`, `"status": "timed_out"` or `"status": "interrupted"` means the outcome is unknown. Do not claim it succeeded or failed.');
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage", "endUserMessage", "assistantMessage"]);
    expect(entries[2]).toMatchObject({ results: [{ callID: "c1", outcome: { status: "cancelled" } }] });
  });

  it("keeps a real result returned within two seconds of the abort", async () => {
    stack.fake.set({ responder: scriptedModel("getBalance") });
    const started: AbortSignal[] = [];
    stack.client.registerTool("getBalance", (_args, { signal }) => {
      started.push(signal);
      return new Promise((resolve) => signal.addEventListener("abort", () => setTimeout(() => resolve({ balance: 42 }), 300)));
    });
    const first = stack.conversation.sendMessage("Do it");
    await vi.waitFor(() => expect(started).toHaveLength(1));
    void stack.conversation.sendMessage("Something else");
    expect(await first).toEqual({ status: "completed", text: 'Read: {"status":"ok","result":{"balance":42}}' });
  });

  it("times out after its declared timeout and the grace, and the call carries that timeout", async () => {
    stack.fake.set({ responder: scriptedModel("createPaymentLink") });
    const { handler, signals } = waitingHandler();
    stack.client.registerTool("createPaymentLink", handler);
    const events: ConversationEvent[] = [];
    const startedAt = Date.now();
    const outcome = await stack.conversation.sendMessage("Do it", { onEvent: (event) => events.push(event) });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(3_000);
    expect(signals[0]?.aborted).toBe(true);
    expect(events.find((event) => event.kind === "tool.call")).toMatchObject({ timeoutSeconds: 1 });
    expect(outcome).toMatchObject({ status: "completed", text: expect.stringContaining('"status":"timed_out"') });
    expect((await stack.conversation.read()).entries[2]).toMatchObject({ results: [{ callID: "c1", outcome: { status: "timed_out" } }] });
  });

  it("is closed as interrupted, without running a handler, by a new page that opens the Conversation", async () => {
    stack.fake.set({ responder: scriptedModel("getBalance") });
    let release: (value: unknown) => void = () => undefined;
    const original = vi.fn(() => new Promise((resolve) => (release = resolve)));
    stack.client.registerTool("getBalance", original);
    const first = stack.conversation.sendMessage("Do it");
    await vi.waitFor(() => expect(original).toHaveBeenCalled());
    const page = anotherPage();
    const elsewhere = vi.fn();
    page.registerTool("getBalance", elsewhere);
    const reopened = await page.openConversation(stack.conversation.conversationID).read();
    expect(elsewhere).not.toHaveBeenCalled();
    expect(reopened.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage"]);
    expect(reopened.entries[2]).toMatchObject({ results: [{ callID: "c1", outcome: { status: "interrupted" } }] });
    release({ balance: 42 });
    expect(await first).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 409, code: "toolResultsMismatch" });
    expect(requestBodies(stack.fake)).toHaveLength(2);
  });

  it("keeps its results when a new page opens the Conversation while the results Turn waits on the Organization's link lookup", async () => {
    stack.fake.set({ responder: scriptedModel("getBalance") });
    const query = pg.Pool.prototype.query;
    let releaseLookup: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (releaseLookup = resolve));
    let lookups = 0;
    stack.client.registerTool("getBalance", async () => {
      vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: Parameters<pg.Pool["query"]>) {
        if (typeof args[0] === "string" && args[0].startsWith("SELECT clerk_organization_id")) {
          lookups += 1;
          if (lookups === 1) {
            return held.then(() => Reflect.apply(query, this, args));
          }
        }
        return Reflect.apply(query, this, args);
      } as pg.Pool["query"]);
      return { balance: 42 };
    });
    const first = stack.conversation.sendMessage("Do it");
    await vi.waitFor(() => expect(lookups).toBe(1));
    const reopened = anotherPage().openConversation(stack.conversation.conversationID).read();
    await new Promise((resolve) => setTimeout(resolve, 300));
    releaseLookup();
    expect(await first).toEqual({ status: "completed", text: 'Read: {"status":"ok","result":{"balance":42}}' });
    await reopened;
    const { entries } = await stack.conversation.read();
    expect(entries[2]).toMatchObject({ results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] });
  });

  it("survives a reload: history keeps the call and its interrupted result, and the Conversation goes on", async () => {
    stack.fake.set({ responder: scriptedModel("getBalance") });
    const { handler, signals } = waitingHandler();
    stack.client.registerTool("getBalance", handler);
    void stack.conversation.sendMessage("Do it");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    stack.client.close();
    const reloaded = anotherPage().openConversation(stack.conversation.conversationID);
    const history = await reloaded.read();
    expect(history.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage"]);
    expect(history.entries[1]).toMatchObject({ outstanding: false, calls: [{ callID: "c1", name: "getBalance", arguments: { currency: "EUR", amount: 5 } }] });
    expect(JSON.parse(toolContents(requestBodies(stack.fake)[1]).at(-1) ?? "")).toMatchObject({ status: "interrupted" });
    expect(await reloaded.sendMessage("Still there?")).toEqual({ status: "completed", text: "Answer to Still there?" });
    expect((await reloaded.read()).entries).toHaveLength(6);
  });
});
