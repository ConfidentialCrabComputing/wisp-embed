import { randomUUID } from "node:crypto";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { cursorIssue, encodeCursor } from "../../src/cursors.js";
import { call, createTestAssistant, createTestKey } from "../helpers/api.js";
import { mintSessionToken } from "../helpers/sealed.js";
import { conversationScope, sealTitle } from "../../src/entryCodec.js";
import { createKeyring } from "../../src/rootKey.js";
import { databaseURL, endUserID, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
const others: AssistantClient[] = [];
const marker = "Erasure-Marker-71f3";

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  for (const client of others.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function clientFor(assistantID: string, endUser: string): AssistantClient {
  const client = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID, getSessionToken: () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID: endUser }) });
  others.push(client);
  return client;
}

function search(body: Record<string, unknown>, key = stack.key, assistantID = stack.assistant.assistantID) {
  return call<{ conversations: Record<string, unknown>[]; nextCursor?: string }>(stack.service.url, "POST", `/v1/assistants/${assistantID}/end-user-conversations/search`, { key, body });
}

function erase(body: Record<string, unknown>, key = stack.key, assistantID = stack.assistant.assistantID) {
  return call<{ deletedCount: number }>(stack.service.url, "POST", `/v1/assistants/${assistantID}/end-user-conversations/delete`, { key, body });
}

async function talkedTo(client: AssistantClient, text: string): Promise<string> {
  const conversation = client.startConversation();
  expect(await conversation.sendMessage(text)).toMatchObject({ status: "completed" });
  return conversation.conversationID;
}

async function emptyConversation(): Promise<string> {
  const conversationID = randomUUID();
  const scope = conversationScope(createKeyring(rootKey), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
  await database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, $5)", [
    conversationID,
    scope.organizationID,
    scope.assistantID,
    scope.endUserHash,
    sealTitle({ ...scope, conversationID }, { state: "untitled", title: "" }),
  ]);
  return conversationID;
}

describe("listing a named End User's Conversations with an API key", () => {
  it("pages them newest first with IDs, dates and the stored entry count only, and finds nothing for another End User", async () => {
    expect(await stack.conversation.sendMessage(`${marker} first`)).toMatchObject({ status: "completed" });
    const second = await talkedTo(stack.client, `${marker} second`);
    const third = await talkedTo(stack.client, `${marker} third`);
    const empty = await emptyConversation();
    await talkedTo(clientFor(stack.assistant.assistantID, "someone-else"), `${marker} other`);
    const first = await search({ endUserID, limit: 2 });
    expect(first.status).toBe(200);
    expect(first.body.conversations.map((entry) => entry.conversationID)).toEqual([empty, third]);
    expect(Object.keys(first.body.conversations[0] ?? {}).sort()).toEqual(["conversationID", "createdAt", "lastMessageAt", "messageCount"]);
    expect([first.body.conversations[0]?.lastMessageAt, first.body.conversations[0]?.messageCount, first.body.conversations[1]?.messageCount]).toEqual([null, 0, 2]);
    const rest = await search({ endUserID, limit: 2, cursor: first.body.nextCursor });
    expect([rest.body.conversations.map((entry) => entry.conversationID), rest.body.nextCursor]).toEqual([[second, stack.conversation.conversationID], undefined]);
    expect(JSON.stringify([first.body, rest.body])).not.toContain(marker);
    expect((await search({ endUserID: "never-seen" })).body).toEqual({ conversations: [] });
    expect((await search({ endUserID, cursor: "bm90LWEtY3Vyc29y" })).status).toBe(400);
    for (const activityAt of ["not a time", "2026-02-31 00:00:00+00"]) {
      const cursor = encodeCursor({ activityAt, conversationID: second });
      expect(await search({ endUserID, cursor })).toMatchObject({ status: 400, body: { error: "invalidRequest", issues: cursorIssue } });
    }
  });
});

describe("deleting a named End User's Conversations with an API key", () => {
  it("removes only the selected ones of that End User, at once, and then the End User can neither list, read nor continue them", async () => {
    expect(await stack.conversation.sendMessage("erase me")).toMatchObject({ status: "completed" });
    const kept = await talkedTo(stack.client, "keep me");
    const other = await talkedTo(clientFor(stack.assistant.assistantID, "someone-else"), "not mine");
    const deleted = await erase({ endUserID, conversationIDs: [stack.conversation.conversationID, stack.conversation.conversationID, other] });
    expect(deleted).toMatchObject({ status: 200, body: { deletedCount: 1 } });
    await expect(stack.conversation.read()).rejects.toMatchObject({ httpStatus: 404 });
    expect(await stack.conversation.sendMessage("continue")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 404, code: "conversationNotFound" });
    expect((await stack.client.listConversations()).conversations.map((entry) => entry.conversationID)).toEqual([kept]);
    expect((await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [other])).rows).toHaveLength(1);
    expect((await erase({ endUserID })).body).toEqual({ deletedCount: 1 });
    expect((await stack.client.listConversations()).conversations).toEqual([]);
    expect((await search({ endUserID })).body.conversations).toEqual([]);
  });

  it("ends a Turn that runs on a deleted Conversation as conversationDeleted", async () => {
    stack.fake.set({ frameDelayMs: 150 });
    const pending = stack.conversation.sendMessage("still running");
    await waitFor(async () => (await database.query("SELECT 1 FROM conversation_entries JOIN conversations USING (conversation_key) WHERE conversation_id = $1", [stack.conversation.conversationID])).rows.length === 1);
    expect((await erase({ endUserID })).body).toEqual({ deletedCount: 1 });
    expect(await pending).toMatchObject({ status: "failed", reason: "conversationDeleted", endedBy: "service" });
  });
});

describe("the erasure routes' access", () => {
  it("need an API key that reaches the Assistant, refuse Session Tokens and invalid bodies, and leave other Assistants alone", async () => {
    expect(await stack.conversation.sendMessage("erase me")).toMatchObject({ status: "completed" });
    const otherAssistant = await createTestAssistant(stack.service.url, stack.key);
    const elsewhere = await talkedTo(clientFor(otherAssistant.assistantID, endUserID), "elsewhere");
    const scoped = await createTestKey(stack.service.url, stack.key, { name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    expect((await search({ endUserID }, scoped.key, otherAssistant.assistantID)).status).toBe(404);
    expect((await erase({ endUserID }, scoped.key, otherAssistant.assistantID)).status).toBe(404);
    expect((await erase({ endUserID }, scoped.key)).body).toEqual({ deletedCount: 1 });
    expect((await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [elsewhere])).rows).toHaveLength(1);
    expect((await search({ endUserID }, await stack.token())).status).toBe(401);
    expect((await erase({ endUserID }, "")).status).toBe(401);
    const tooMany = Array.from({ length: 101 }, () => crypto.randomUUID());
    for (const body of [{ endUserID, conversationIDs: [] }, { endUserID, conversationIDs: tooMany }, { endUserID: "" }, { endUserID, extra: true }, { endUserID, limit: 101 }]) {
      expect((await erase(body)).status).toBe(400);
    }
    expect((await search({ endUserID, limit: 0 })).status).toBe(400);
    expect((await search({ endUserID }, stack.key, "not-a-uuid")).status).toBe(404);
  });
});
