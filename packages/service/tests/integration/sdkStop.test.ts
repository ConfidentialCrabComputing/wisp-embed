import { conversationPath } from "@usewisp/embed-protocol/conversation";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { createConversationFor, modelRequests, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, textReply, toolCallReply } from "../helpers/tools.js";

let stack: Stack;

beforeEach(async () => {
  stack = await startStack({ stallTimeoutMs: 20_000 });
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 1 }, clientTools }) });
});

afterEach(async () => {
  await stack.close();
});

async function stored(conversationID: string): Promise<ConversationRecord> {
  return (await call<ConversationRecord>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() })).body;
}

describe("Conversation.stop", () => {
  it("cancels the running Turn on the service, keeps its partial text and lets a send in a new Conversation through at once", async () => {
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    try {
      stack.fake.set({ scenario: "stall", deltas: ["Partial "] });
      const texts: string[] = [];
      const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && texts.push(event.text) });
      await waitFor(() => texts.length > 0);
      expect(await conversation.stop()).toBe("cancelled");
      expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser", partialText: "Partial " });
      expect(await conversation.stop()).toBe("idle");
      stack.fake.set({ scenario: "reply", deltas: ["Next"] });
      expect(await client.startConversation().sendMessage("Other")).toEqual({ status: "completed", text: "Next" });
    } finally {
      client.close();
    }
  });

  it("shares one answer between Stops sent together, and answers idle with nothing running", async () => {
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    try {
      expect(await conversation.stop()).toBe("idle");
      stack.fake.set({ scenario: "stall", deltas: [] });
      const sent = conversation.sendMessage("Hi");
      await waitFor(() => modelRequests(stack.fake).length === 1);
      const stops = [conversation.stop(), conversation.stop()];
      expect(stops[0]).toBe(stops[1]);
      expect(await Promise.all(stops)).toEqual(["cancelled", "cancelled"]);
      expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    } finally {
      client.close();
    }
  });

  it("stops the handlers of a Client Tool round, closes the round as cancelled and asks the model nothing more", async () => {
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    try {
      let handlerSignal: AbortSignal | undefined;
      client.registerTool("getBalance", (_args, { signal }) => {
        handlerSignal = signal;
        return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true }));
      });
      stack.fake.set({ responder: () => toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
      const sent = conversation.sendMessage("Balance?");
      await waitFor(() => handlerSignal !== undefined);
      expect(await conversation.stop()).toBe("cancelled");
      expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
      expect(handlerSignal?.aborted).toBe(true);
      expect(modelRequests(stack.fake)).toHaveLength(1);
      const record = await stored(conversation.conversationID);
      expect(record.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "turnFailed"]);
      expect(record.entries[2]).toMatchObject({ kind: "toolResults", results: [{ callID: "c1", outcome: { status: "cancelled", message: expect.stringContaining("stopped the reply") } }] });
      stack.fake.set({ responder: () => textReply("Fine") });
      expect(await conversation.sendMessage("Thanks")).toEqual({ status: "completed", text: "Fine" });
    } finally {
      client.close();
    }
  });

  it("never sends a message queued behind the stopped Turn", async () => {
    const { client, conversation } = await createConversationFor(stack.service.url, stack.key, stack.assistant.assistantID);
    try {
      stack.fake.set({ scenario: "stall", deltas: [] });
      const first = conversation.sendMessage("First");
      await waitFor(() => modelRequests(stack.fake).length === 1);
      const queued = conversation.sendMessage("Second");
      expect(await conversation.stop()).toBe("cancelled");
      expect(await first).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
      expect(await queued).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
      expect(modelRequests(stack.fake)).toHaveLength(1);
      const record = await stored(conversation.conversationID);
      expect([record.runningMessageID, record.entries.map((entry) => entry.kind)]).toEqual([null, ["endUserMessage", "turnFailed"]]);
    } finally {
      client.close();
    }
  });
});
