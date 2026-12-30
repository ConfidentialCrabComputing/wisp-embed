import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { imageFixtures } from "../../../protocol/tests/fixtures/images.js";
import { sweepRetention, sweepRoute } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, createTestOrganization, testDocument, newClerkOrganizationID } from "../helpers/api.js";
import { isTitleRequest } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { age, exists, holds, keyOf, startRetentionStack } from "../helpers/retention.js";
import type { RetentionStack } from "../helpers/retention.js";
import { rootKey, waitFor } from "../helpers/stack.js";
import { lastMessageAt } from "../helpers/storage.js";
import { clientTools, textReply, toolCallReply } from "../helpers/tools.js";

const keyring = createKeyring(rootKey);
const ignoreReports = () => undefined;
const fresh = isolatedDatabase("wisp_embed_retention");
let database: pg.Pool;
let stack: RetentionStack;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 4 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

beforeEach(async () => {
  stack = await startRetentionStack(fresh.url, 100);
});

afterEach(() => stack.close());

describe("an Assistant's retention", () => {
  it("is at least 15 minutes, never zero", async () => {
    const organization = await createTestOrganization(stack.service.url, "Example", newClerkOrganizationID());
    const create = (retentionMinutes: number) => call(stack.service.url, "POST", "/v1/assistants", { key: organization.apiKey.key, body: testDocument({ retentionMinutes }) });
    expect([(await create(0)).status, (await create(14)).status, (await create(15)).status]).toEqual([400, 400, 201]);
  });

  it("deletes, without any request, an idle Conversation and every row under it, keeps a recent one and the usage ledger, and the End User then finds nothing", async () => {
    const { client } = await stack.assistant(15);
    const idle = client.startConversation({ contextualUpdates: ["On the invoices page"] });
    expect(await idle.sendMessage("Old", { images: [new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" })] })).toMatchObject({ status: "completed" });
    const recent = client.startConversation();
    expect(await recent.sendMessage("New")).toMatchObject({ status: "completed" });
    const usage = async () => (await database.query("SELECT 1 FROM usage_records")).rows.length;
    await waitFor(async () => (await usage()) === 4);
    const idleKey = await keyOf(database, idle.conversationID);
    expect(await Promise.all(["conversation_entries", "conversation_images", "contextual_updates"].map((table) => holds(database, table, idleKey)))).toEqual([true, true, true]);
    await age(database, idle.conversationID, 16);
    await waitFor(async () => !(await exists(database, idle.conversationID)));
    expect(await Promise.all(["conversation_entries", "conversation_images", "contextual_updates"].map((table) => holds(database, table, idleKey)))).toEqual([false, false, false]);
    expect([await exists(database, recent.conversationID), await usage()]).toEqual([true, 4]);
    await expect(idle.read()).rejects.toMatchObject({ reason: "refused", httpStatus: 404 });
    expect((await client.listConversations()).conversations.map((conversation) => conversation.conversationID)).toEqual([recent.conversationID]);
    expect(stack.logs.filter((record) => record.route === sweepRoute)).toEqual([]);
  });

  it("applies a shortened retention to existing Conversations at the next sweep", async () => {
    const { key, assistantID, client } = await stack.assistant(60);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Kept for an hour")).toMatchObject({ status: "completed" });
    await age(database, conversation.conversationID, 30);
    await sweepRetention(database, keyring, ignoreReports);
    expect(await exists(database, conversation.conversationID)).toBe(true);
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${assistantID}`, { key, body: testDocument({ retentionMinutes: 15 }) })).status).toBe(200);
    await waitFor(async () => !(await exists(database, conversation.conversationID)));
  });

  it("deletes an open Conversation too, and its Turn ends conversationDeleted without storing or recreating anything", async () => {
    const { client } = await stack.assistant(15);
    const conversation = client.startConversation();
    stack.fake.set({ frameDelayMs: 150 });
    const pending = conversation.sendMessage("Still talking");
    await waitFor(async () => (await database.query("SELECT 1 FROM conversation_entries JOIN conversations USING (conversation_key) WHERE conversation_id = $1", [conversation.conversationID])).rows.length === 1);
    const conversationKey = await keyOf(database, conversation.conversationID);
    await age(database, conversation.conversationID, 20);
    expect(await pending).toMatchObject({ status: "failed", reason: "conversationDeleted", endedBy: "service" });
    expect([await exists(database, conversation.conversationID), await holds(database, "conversation_entries", conversationKey)]).toEqual([false, false]);
  });
});

describe("the retention clock", () => {
  it("is not moved by reading the Conversation, listing or a Contextual Update", async () => {
    const { client } = await stack.assistant(15);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    await age(database, conversation.conversationID, 10);
    const before = await lastMessageAt(database, conversation.conversationID);
    await conversation.read();
    await conversation.addContextualUpdate("On the payouts page");
    await client.listConversations();
    expect(await lastMessageAt(database, conversation.conversationID)).toBe(before);
  });

  it("is moved by a stored tool round, tool results, a stored answer and a stored failure, each aged an hour before", async () => {
    const { client } = await stack.assistant(120, { clientTools });
    const conversation = client.startConversation();
    const sinceLastMessage = async () => Date.now() - (await lastMessageAt(database, conversation.conversationID));
    const anHourAgo = () => age(database, conversation.conversationID, 60);
    let duringAnswer = Infinity;
    stack.fake.set({
      responder: async (request) => {
        if (isTitleRequest(JSON.stringify(request))) {
          return undefined;
        }
        if (request.messages.at(-1)?.role === "tool") {
          duringAnswer = await sinceLastMessage();
          await anHourAgo();
          return textReply("Read");
        }
        await anHourAgo();
        return toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]);
      },
    });
    let afterRound = Infinity;
    client.registerTool("getBalance", async () => {
      afterRound = await sinceLastMessage();
      await anHourAgo();
      return 42;
    });
    expect(await conversation.sendMessage("Balance?")).toMatchObject({ status: "completed" });
    expect([afterRound, duringAnswer, await sinceLastMessage()].every((since) => since < 60_000)).toBe(true);
    stack.fake.set({
      responder: async (request) => {
        if (isTitleRequest(JSON.stringify(request))) {
          return undefined;
        }
        await anHourAgo();
        return { status: 400, body: '{"error":{"message":"bad request"}}' };
      },
    });
    expect(await conversation.sendMessage("Again")).toMatchObject({ status: "failed" });
    expect(await sinceLastMessage()).toBeLessThan(60_000);
  });
});
