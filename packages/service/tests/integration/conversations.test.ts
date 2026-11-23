import { randomUUID } from "node:crypto";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import type { AssistantClient } from "@wisp-embed/sdk/client";
import { mintSessionToken } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestAssistant, testDocument } from "../helpers/api.js";
import { isTitleRequest } from "../helpers/fakeProxy.js";
import { conversationScope, sealTitle } from "../../src/entryCodec.js";
import { createKeyring } from "../../src/rootKey.js";
import { databaseURL, endUserID, modelRequests, rootKey, serviceConfig, startStack, startTestService, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { requestBodies, transcript } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
const clients: AssistantClient[] = [];

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const client of clients.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function clientFor(endUser: string, assistantID = stack.assistant.assistantID, serviceURL = stack.service.url): AssistantClient {
  const client = createAssistantClient({ verification: "off", serviceURL, assistantID, getSessionToken: () => mintSessionToken({ serviceURL, apiKey: stack.key, assistantID, endUserID: endUser }) });
  clients.push(client);
  return client;
}

function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => ({ ...(error as object) }),
  );
}

describe("stored Conversations through the SDK", () => {
  it("creates a Conversation, sends two Turns, lists it newest first with a title, reads it, continues it and deletes it", async () => {
    stack.fake.set({ deltas: ["Your balance", " is fine"], titleDeltas: ["Balance check"] });
    const client = stack.client;
    const conversation = stack.conversation;
    const empty = randomUUID();
    const scope = conversationScope(createKeyring(rootKey), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
    await database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, $5)", [
      empty,
      scope.organizationID,
      scope.assistantID,
      scope.endUserHash,
      sealTitle({ ...scope, conversationID: empty }, { state: "untitled", title: "" }),
    ]);
    expect((await client.openConversation(empty).read()).entries).toEqual([]);
    const older = client.startConversation();
    expect(await older.sendMessage("Hello")).toMatchObject({ status: "completed" });
    expect(await conversation.sendMessage("What is my balance?")).toEqual({ status: "completed", text: "Your balance is fine" });
    expect(await conversation.sendMessage("And refunds?")).toEqual({ status: "completed", text: "Your balance is fine" });
    const listed = await client.listConversations();
    expect(listed.conversations.map((summary) => summary.conversationID)).toEqual([conversation.conversationID, older.conversationID]);
    expect(listed.conversations.map((summary) => summary.conversationID)).not.toContain(empty);
    await waitFor(async () => (await client.listConversations()).conversations[0]?.title === "Balance check");
    expect((await client.listConversations()).conversations[0]?.title).toBe("Balance check");
    const titleCall = stack.fake.requests.find((request) => request.body.includes("What is my balance?") && !modelRequests(stack.fake).includes(request));
    expect(titleCall?.body).toContain("Your balance is fine");
    const record = await client.openConversation(conversation.conversationID).read();
    expect(record).toMatchObject({ conversationID: conversation.conversationID, title: "Balance check", runningMessageID: null });
    expect(record.entries.map((entry) => [entry.sequence, entry.kind])).toEqual([
      [1, "endUserMessage"],
      [2, "assistantMessage"],
      [3, "endUserMessage"],
      [4, "assistantMessage"],
    ]);
    expect(record.entries[0]).toMatchObject({ text: "What is my balance?" });
    const continued = client.openConversation(conversation.conversationID);
    expect(await continued.sendMessage("Thanks")).toMatchObject({ status: "completed" });
    expect(transcript(requestBodies(stack.fake).at(-1))).toEqual([
      { role: "user", content: "What is my balance?" },
      { role: "assistant", content: "Your balance is fine" },
      { role: "user", content: "And refunds?" },
      { role: "assistant", content: "Your balance is fine" },
      { role: "user", content: "Thanks" },
    ]);
    await client.deleteConversation(conversation.conversationID);
    expect(await failure(continued.read())).toMatchObject({ reason: "refused", httpStatus: 404 });
    expect((await client.listConversations()).conversations.map((summary) => summary.conversationID)).toEqual([older.conversationID]);
  });

  it("keeps the provisional title when the title answer is cut short", async () => {
    stack.fake.set({ titleFailure: "cutShort" });
    expect(await stack.conversation.sendMessage("Refund the last invoice")).toMatchObject({ status: "completed" });
    await waitFor(() => stack.fake.requests.some((request) => isTitleRequest(request.body)));
    for (let check = 0; check < 10; check += 1) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect((await stack.conversation.read()).title).toBe("Refund the last invoice");
    }
  });

  it("gives up on a title call after 30 seconds and keeps the provisional title", async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const bounds: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      bounds.push(milliseconds);
      if (milliseconds === 30_000) {
        return timeout(150);
      }
      return timeout(milliseconds);
    });
    stack.fake.set({ titleFailure: "slow" });
    expect(await stack.conversation.sendMessage("Refund the last invoice")).toMatchObject({ status: "completed" });
    await waitFor(() => stack.fake.disconnects() > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(bounds).toContain(30_000);
    expect((await stack.conversation.read()).title).toBe("Refund the last invoice");
  });

  it("titles a Conversation with the first message's opening when its Turn is accepted", async () => {
    stack.fake.set({ scenario: "unavailable" });
    expect(await stack.conversation.sendMessage("Create a payment link for Northwind Bakery for 450 euros please")).toMatchObject({ status: "failed" });
    const listed = await stack.client.listConversations();
    expect(listed.conversations[0]?.title).toBe("Create a payment link for Northwind Bakery for 450 euros ple");
    const emoji = stack.client.startConversation();
    await emoji.sendMessage(`${"a".repeat(59)}😀 and more`);
    expect((await emoji.read()).title).toBe(`${"a".repeat(59)}😀`);
  });

  it("loses nothing across a restart, and the next model request carries the stored history", async () => {
    stack.fake.set({ deltas: ["Stored answer"] });
    const before = await startTestService(serviceConfig(stack.fake), () => undefined);
    const conversation = clientFor(endUserID, stack.assistant.assistantID, before.url).startConversation();
    await conversation.sendMessage("Before the restart");
    await before.close();
    const restarted = await startTestService(serviceConfig(stack.fake, { proxyRefreshToken: stack.fake.issued.at(-1) ?? "" }), () => undefined);
    try {
      const after = clientFor(endUserID, stack.assistant.assistantID, restarted.url).openConversation(conversation.conversationID);
      expect((await after.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
      expect(await after.sendMessage("After the restart")).toMatchObject({ status: "completed" });
      const messages = transcript(requestBodies(stack.fake).at(-1)).map((message) => message.content);
      expect(messages).toEqual(["Before the restart", "Stored answer", "After the restart"]);
    } finally {
      await restarted.close();
    }
  });

  it("gives another End User, and the same End User on another Assistant, nothing but 404", async () => {
    await stack.conversation.sendMessage("Mine");
    const conversationID = stack.conversation.conversationID;
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    for (const client of [clientFor("someone-else"), clientFor(endUserID, other.assistantID)]) {
      expect((await client.listConversations()).conversations).toEqual([]);
      const foreign = client.openConversation(conversationID);
      expect(await failure(foreign.read())).toMatchObject({ reason: "refused", httpStatus: 404 });
      expect(await foreign.sendMessage("Theirs")).toEqual({ status: "failed", reason: "refused", httpStatus: 404, code: "conversationNotFound" });
      expect(await failure(client.deleteConversation(conversationID))).toMatchObject({ reason: "refused", httpStatus: 404 });
    }
    expect((await stack.conversation.read()).entries).toHaveLength(2);
  });

  it("pages the history newest first with an opaque cursor", async () => {
    const created: string[] = [];
    for (let index = 0; index < 22; index += 1) {
      const conversation = stack.client.startConversation();
      await conversation.sendMessage("Hi");
      created.push(conversation.conversationID);
    }
    await database.query("UPDATE conversations SET last_message_at = now() - make_interval(mins => array_position($1::uuid[], conversation_id)) WHERE conversation_id = ANY($1::uuid[])", [created]);
    const first = await stack.client.listConversations();
    expect(first.conversations).toHaveLength(20);
    expect(first.nextCursor).toBeDefined();
    const second = await stack.client.listConversations({ cursor: first.nextCursor });
    expect(second.nextCursor).toBeUndefined();
    expect([...first.conversations, ...second.conversations].map((summary) => summary.conversationID)).toEqual(created);
    expect(await failure(stack.client.listConversations({ cursor: "not-a-cursor" }))).toMatchObject({ reason: "refused", httpStatus: 400 });
    const impossible = Buffer.from(JSON.stringify({ lastMessageAt: "2026-99-99 99:99:99+00", conversationID: created[0] })).toString("base64url");
    expect(await failure(stack.client.listConversations({ cursor: impossible }))).toMatchObject({ reason: "refused", httpStatus: 400 });
  });
});
