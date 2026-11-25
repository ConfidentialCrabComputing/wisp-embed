import { randomUUID } from "node:crypto";
import { contextualUpdatesPath } from "@wisp-embed/protocol/contextualUpdate";
import { turnPath } from "@wisp-embed/protocol/turn";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import type { AssistantClient } from "@wisp-embed/sdk/client";
import { mintSessionToken } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { databaseURL, endUserID, modelRequests, postTurn, rawFrames, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { answering, clientTools, requestBodies, tailBlock } from "../helpers/tools.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function clientOn(serviceURL: string): AssistantClient {
  const getSessionToken = () => mintSessionToken({ serviceURL, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID, promptVariables: { plan: "pro" } });
  return createAssistantClient({ verification: "off", serviceURL, assistantID: stack.assistant.assistantID, getSessionToken });
}

function lastTail(): string {
  return tailBlock(requestBodies(stack.fake).at(-1));
}

function updatesIn(tail: string): string[] {
  return [...tail.matchAll(/\] Update from the End User's browser:\n<third-party-content>\n([\s\S]*?)\n<\/third-party-content>/g)].map((match) => match[1] ?? "");
}

describe("Contextual Updates", () => {
  it("are queued at start and before storage, stored with the first Turn, then through the SDK call, survive a restart and reach the next request framed", async () => {
    const before = await startTestService(serviceConfig(stack.fake), () => undefined);
    const beforeClient = clientOn(before.url);
    const created = beforeClient.startConversation({ contextualUpdates: ["On the invoices page"] });
    await created.addContextualUpdate("Selected invoice INV-42");
    expect(modelRequests(stack.fake)).toEqual([]);
    expect(await created.sendMessage("What am I looking at?", { contextualUpdates: ["Scrolled to the totals"] })).toMatchObject({ status: "completed" });
    expect(updatesIn(lastTail())).toEqual(["On the invoices page", "Selected invoice INV-42", "Scrolled to the totals"]);
    expect(lastTail()).toMatch(/\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] Update from the End User's browser:\n<third-party-content>\nOn the invoices page/);
    beforeClient.close();
    await before.close();
    const restarted = await startTestService(serviceConfig(stack.fake, { proxyRefreshToken: stack.fake.issued.at(-1) ?? stack.fake.initialRefreshToken }), () => undefined);
    try {
      const after = clientOn(restarted.url).openConversation(created.conversationID);
      await after.addContextualUpdate("Opened the PDF");
      expect(modelRequests(stack.fake)).toHaveLength(1);
      expect(await after.sendMessage("And now?")).toMatchObject({ status: "completed" });
      expect(updatesIn(lastTail())).toEqual(["On the invoices page", "Selected invoice INV-42", "Scrolled to the totals", "Opened the PDF"]);
      expect((await after.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
    } finally {
      await restarted.close();
    }
    const { rows } = await database.query<{ content: Buffer }>("SELECT content FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [created.conversationID]);
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => /invoices|INV-42|totals/.test(row.content.toString("latin1")))).toEqual([]);
  });

  it("send exactly the latest 10, oldest first, and keep every one stored", async () => {
    await stack.conversation.sendMessage("Hello");
    for (let index = 1; index <= 12; index += 1) {
      await stack.conversation.addContextualUpdate(`update ${index}`);
    }
    await stack.conversation.sendMessage("Hi");
    expect(updatesIn(lastTail())).toEqual(Array.from({ length: 10 }, (_unused, index) => `update ${index + 3}`));
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [stack.conversation.conversationID]);
    expect(rows).toHaveLength(12);
  });

  it("queued before storage keep only the latest 10, in order, for the first Turn", async () => {
    for (let index = 1; index <= 12; index += 1) {
      await stack.conversation.addContextualUpdate(`update ${index}`);
    }
    expect(stack.sdkRequests).toEqual([]);
    await stack.conversation.sendMessage("Hi");
    expect(updatesIn(lastTail())).toEqual(Array.from({ length: 10 }, (_unused, index) => `update ${index + 3}`));
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [stack.conversation.conversationID]);
    expect(rows).toHaveLength(10);
  });

  it("over 4 KB of UTF-8, or more than 10 at once, are refused by the SDK before any request", async () => {
    const tooLong = "a".repeat(4_097);
    expect(() => stack.client.startConversation({ contextualUpdates: [tooLong] })).toThrow(RangeError);
    await expect(stack.conversation.addContextualUpdate(tooLong)).rejects.toThrow(RangeError);
    await expect(stack.conversation.addContextualUpdate("")).rejects.toThrow(RangeError);
    await expect(stack.conversation.sendMessage("Hi", { contextualUpdates: ["é".repeat(2_049)] })).rejects.toThrow(RangeError);
    await expect(stack.conversation.sendMessage("Hi", { contextualUpdates: Array.from({ length: 11 }, () => "x") })).rejects.toThrow(RangeError);
    expect(stack.sdkRequests).toEqual([]);
    await stack.conversation.addContextualUpdate("é".repeat(2_048));
    expect(await stack.conversation.sendMessage("Hi", { contextualUpdates: [] })).toMatchObject({ status: "completed" });
    expect(updatesIn(lastTail())).toEqual(["é".repeat(2_048)]);
  });

  it("over 4 KB, more than 10 or empty are refused by the service on every route, storing nothing", async () => {
    await stack.conversation.sendMessage("Hi");
    const token = await stack.token();
    const { assistantID } = stack.assistant;
    const { conversationID } = stack.conversation;
    const refused = [["a".repeat(4_097)], ["é".repeat(2_049)], Array.from({ length: 11 }, () => "x"), [""], []];
    for (const contextualUpdates of refused) {
      expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, conversationID), { key: token, body: { contextualUpdates } })).status).toBe(400);
      expect((await call(stack.service.url, "POST", turnPath(assistantID, conversationID), { key: token, body: { messageID: randomUUID(), message: { text: "Hi" }, contextualUpdates } })).status).toBe(400);
    }
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, conversationID), { key: token, rawBody: "{" })).status).toBe(400);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, "00000000-0000-4000-8000-000000000000"), { key: token, body: { contextualUpdates: ["x"] } })).status).toBe(404);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, "not-a-uuid"), { key: token, body: { contextualUpdates: ["x"] } })).status).toBe(404);
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID]);
    expect(rows).toEqual([]);
    expect(modelRequests(stack.fake)).toHaveLength(1);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, conversationID), { key: token, body: { contextualUpdates: ["a".repeat(4_096)] } })).status).toBe(204);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(assistantID, conversationID), { key: token, rawBody: "x".repeat(300_000) })).status).toBe(413);
  });

  it("are refused on another End User's Conversation as if it did not exist", async () => {
    await stack.conversation.sendMessage("Hi");
    const other = createAssistantClient({
      verification: "off",
      serviceURL: stack.service.url,
      assistantID: stack.assistant.assistantID,
      getSessionToken: () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID: "someone-else" }),
    });
    try {
      await expect(other.openConversation(stack.conversation.conversationID).addContextualUpdate("Mine now")).rejects.toMatchObject({ reason: "refused", httpStatus: 404 });
    } finally {
      other.close();
    }
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [stack.conversation.conversationID]);
    expect(rows).toEqual([]);
  });

  it("ride with an accepted results Turn and reach the request that answers it", async () => {
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
    stack.fake.set({ responder: answering([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const token = await stack.token();
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const opened = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Balance?" }, createsConversation: true }), token)).text());
    const turnID = (opened[0]?.event as { turnID?: string } | undefined)?.turnID;
    expect(opened.at(-1)?.event.kind).toBe("turn.toolResultsRequired");
    const results = { turnID, results: [{ callID: "c1", outcome: { status: "ok", result: 42 } }] };
    const answered = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ toolResults: results, contextualUpdates: ["Opened the balance card"] }), token)).text());
    expect(answered.at(-1)?.event.kind).toBe("turn.completed");
    expect(updatesIn(lastTail())).toEqual(["Opened the balance card"]);
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [stack.conversation.conversationID]);
    expect(rows).toHaveLength(1);
  });

  it("ride with a results Turn too, stored only when the Turn is accepted", async () => {
    await stack.conversation.sendMessage("Hi");
    const token = await stack.token();
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const refused = await call(stack.service.url, "POST", path, { key: token, body: { toolResults: { turnID: "00000000-0000-4000-8000-000000000000", results: [{ callID: "a", outcome: { status: "ok", result: 1 } }] }, contextualUpdates: ["Refused with its Turn"] } });
    expect(refused.status).toBe(409);
    const { rows } = await database.query("SELECT 1 FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [stack.conversation.conversationID]);
    expect(rows).toEqual([]);
  });
});
