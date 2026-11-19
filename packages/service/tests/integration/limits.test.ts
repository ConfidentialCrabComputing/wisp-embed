import { turnPath } from "@wisp-embed/protocol/turn";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import type { AssistantClient } from "@wisp-embed/sdk/client";
import { mintSessionToken } from "@wisp-embed/server/sessionTokens";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, createTestAssistant, operatorToken, testDocument } from "../helpers/api.js";
import { databaseURL, modelRequests, postTurn, rawFrames, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { age } from "../helpers/retention.js";
import { lastMessageAt } from "../helpers/storage.js";
import { answering, clientTools, textReply, toolContents } from "../helpers/tools.js";

let stack: Stack;
const clients: AssistantClient[] = [];
const database = new pg.Pool({ connectionString: databaseURL });

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function nextUTCMidnight(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();
}

function nextUTCMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

async function assistantWith(limits: Record<string, number>, extra: Record<string, unknown> = {}): Promise<{ assistantID: string; clientFor: (endUserID: string) => AssistantClient }> {
  const document = testDocument({ limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, ...limits }, ...extra });
  const { assistantID } = await createTestAssistant(stack.service.url, stack.key, document);
  const clientFor = (endUserID: string) => {
    const getSessionToken = () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID, promptVariables: { plan: "pro" } });
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID, getSessionToken });
    clients.push(client);
    return client;
  };
  return { assistantID, clientFor };
}

async function titleUsage(assistantID: string, count: number): Promise<void> {
  const titles = async () => (await database.query("SELECT 1 FROM usage_records WHERE assistant_id = $1 AND kind = 'title'", [assistantID])).rows.length;
  await waitFor(async () => (await titles()) >= count);
}

async function holdsOf(assistantID: string): Promise<number> {
  return (await database.query("SELECT 1 FROM usage_holds WHERE assistant_id = $1", [assistantID])).rows.length;
}

async function shiftUsage(assistantID: string, interval: string): Promise<void> {
  await database.query(`UPDATE usage_records SET created_at = created_at - interval '${interval}' WHERE assistant_id = $1`, [assistantID]);
}

describe("the End User's daily tokens", () => {
  it("refuse the Turn once used up, with the next UTC midnight and nothing stored, and the Conversation answers again after the reset", async () => {
    const { assistantID, clientFor } = await assistantWith({ tokensPerEndUserPerDay: 30 });
    const conversation = await clientFor("daily").createConversation();
    expect(await conversation.sendMessage("One")).toMatchObject({ status: "completed" });
    await titleUsage(assistantID, 1);
    expect(await conversation.sendMessage("Two")).toMatchObject({ status: "completed" });
    const stored = (await conversation.read()).entries.length;
    expect(await conversation.sendMessage("Three")).toEqual({ status: "limit", scope: "endUserDay", retryAt: nextUTCMidnight() });
    const record = await conversation.read();
    expect([record.entries.length, record.openTurn]).toEqual([stored, null]);
    await shiftUsage(assistantID, "1 day");
    expect(await conversation.sendMessage("Three again")).toMatchObject({ status: "completed" });
  });

  it("count the hold of a Turn still running, and one End User's limit leaves another's Turns alone", async () => {
    const { assistantID, clientFor } = await assistantWith({ tokensPerEndUserPerDay: 1_000 });
    const client = clientFor("holder");
    const [running, waiting] = [await client.createConversation(), await client.createConversation()];
    stack.fake.set({ frameDelayMs: 150 });
    const first = running.sendMessage("Slow");
    await waitFor(async () => (await holdsOf(assistantID)) === 1);
    expect(await waiting.sendMessage("Meanwhile")).toEqual({ status: "limit", scope: "endUserDay", retryAt: nextUTCMidnight() });
    expect(await (await clientFor("someone-else").createConversation()).sendMessage("Mine")).toMatchObject({ status: "completed" });
    expect(await first).toMatchObject({ status: "completed" });
    stack.fake.set({ frameDelayMs: 0 });
    expect(await waiting.sendMessage("After")).toMatchObject({ status: "completed" });
    await waitFor(async () => (await holdsOf(assistantID)) === 0);
    expect(await holdsOf(assistantID)).toBe(0);
  });
});

describe("the End User's open Turns", () => {
  it("refuse a Turn on another Conversation while one is live, with a short retry, and let it through once that one ends or its lease expires", async () => {
    const { assistantID, clientFor } = await assistantWith({ concurrentTurnsPerEndUser: 1 });
    const client = clientFor("concurrent");
    const [live, other] = [await client.createConversation(), await client.createConversation()];
    stack.fake.set({ frameDelayMs: 150 });
    const first = live.sendMessage("Slow");
    await waitFor(async () => (await holdsOf(assistantID)) === 1);
    const refused = await other.sendMessage("Meanwhile");
    expect(refused).toMatchObject({ status: "limit", scope: "concurrentTurns" });
    const retryAt = Date.parse((refused as { retryAt: string }).retryAt);
    expect(retryAt - Date.now()).toBeGreaterThan(0);
    expect(retryAt - Date.now()).toBeLessThanOrEqual(5_000);
    expect(await first).toMatchObject({ status: "completed" });
    stack.fake.set({ frameDelayMs: 0 });
    expect(await other.sendMessage("Released")).toMatchObject({ status: "completed" });
    await database.query("UPDATE conversations SET turn_id = gen_random_uuid(), turn_expires_at = now() + interval '1 minute' WHERE conversation_id = $1", [live.conversationID]);
    expect(await other.sendMessage("Still blocked")).toMatchObject({ status: "limit", scope: "concurrentTurns" });
    await database.query("UPDATE conversations SET turn_expires_at = now() - interval '1 second' WHERE conversation_id = $1", [live.conversationID]);
    expect(await other.sendMessage("Expired")).toMatchObject({ status: "completed" });
  });
});

describe("the Organization's monthly tokens", () => {
  it("refuse every End User of the Organization until the next UTC month", async () => {
    const { assistantID, clientFor } = await assistantWith({});
    const [first, second] = [await clientFor("first").createConversation(), await clientFor("second").createConversation()];
    expect(await first.sendMessage("Spend")).toMatchObject({ status: "completed" });
    await titleUsage(assistantID, 1);
    const limited = await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 20 } });
    expect(limited.status).toBe(200);
    for (const conversation of [first, second]) {
      expect(await conversation.sendMessage("Again")).toEqual({ status: "limit", scope: "organizationMonth", retryAt: nextUTCMonth() });
    }
    await shiftUsage(assistantID, "32 days");
    expect(await second.sendMessage("Next month")).toMatchObject({ status: "completed" });
  });
});

describe("a limit", () => {
  it("is one turn.limit event in a successful stream, logged as limit", async () => {
    const { assistantID, clientFor } = await assistantWith({ tokensPerEndUserPerDay: 1 });
    const conversation = await clientFor("raw").createConversation();
    expect(await conversation.sendMessage("Spend")).toMatchObject({ status: "completed" });
    const token = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID: "raw", promptVariables: { plan: "pro" } })).token;
    stack.logs.length = 0;
    const response = await postTurn(stack.service.url, turnPath(assistantID, conversation.conversationID), JSON.stringify({ message: { text: "More" } }), token);
    expect([response.status, response.headers.get("content-type")]).toEqual([200, "text/event-stream"]);
    expect(rawFrames(await response.text())).toEqual([{ eventID: "1", event: { seq: 1, kind: "turn.limit", scope: "endUserDay", retryAt: nextUTCMidnight() } }]);
    expect(stack.logs.filter((record) => record.route.endsWith("/turns")).map((record) => [record.status, record.outcome])).toEqual([[200, "limit"]]);
  });

  it("met by a results Turn stores the results without calling the model, and the next message's request reads them", async () => {
    const { assistantID, clientFor } = await assistantWith({ tokensPerEndUserPerDay: 12 }, { clientTools });
    const client = clientFor("tools");
    stack.fake.set({ responder: answering([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const conversation = await client.createConversation();
    const lastMessage = () => lastMessageAt(database, conversation.conversationID);
    let aged = 0;
    client.registerTool("getBalance", async () => {
      await age(database, conversation.conversationID, 45);
      aged = await lastMessage();
      return 42;
    });
    expect(await conversation.sendMessage("Balance?")).toEqual({ status: "limit", scope: "endUserDay", retryAt: nextUTCMidnight() });
    expect(await lastMessage()).toBeGreaterThan(aged + 30 * 60 * 1000);
    const stored = await conversation.read();
    expect([stored.entries.map((entry) => entry.kind), stored.openTurn]).toEqual([["endUserMessage", "toolCalls", "toolResults"], null]);
    const round = stored.entries.find((entry) => entry.kind === "toolCalls");
    const token = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID: "tools", promptVariables: { plan: "pro" } })).token;
    const again = await postTurn(stack.service.url, turnPath(assistantID, conversation.conversationID), JSON.stringify({ toolResults: { turnID: round?.turnID, results: [{ callID: "c1", outcome: { status: "ok", result: 42 } }] } }), token);
    expect([again.status, await again.json()]).toEqual([409, { error: "toolResultsMismatch" }]);
    const calls = modelRequests(stack.fake).length;
    await shiftUsage(assistantID, "1 day");
    stack.fake.set({ responder: (request) => textReply(`Read: ${toolContents(request).join(" | ")}`) });
    expect(await conversation.sendMessage("So?")).toMatchObject({ status: "completed", text: expect.stringContaining("42") });
    expect(modelRequests(stack.fake)).toHaveLength(calls + 1);
  });
});
