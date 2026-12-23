import { randomUUID } from "node:crypto";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { createTransport, isResponse } from "@usewisp/embed-sdk/transport";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, createTestAssistant, publicDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { age, exists } from "../helpers/retention.js";
import { databaseURL, modelRequests, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { answering, clientTools, requestBodies } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
let assistant: TestAssistant;
const clients: AssistantClient[] = [];

beforeEach(async () => {
  stack = await startStack();
  stack.fake.set({ deltas: ["Hello again"] });
  assistant = await createTestAssistant(stack.service.url, stack.key, publicDocument({ clientTools }));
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

function reloaded(store: BrowserKeyStore): BrowserKeyStore {
  return { read: (slot) => store.read(slot), keepFirst: (slot, pair) => store.keepFirst(slot, pair) };
}

function visit(store: BrowserKeyStore): AssistantClient {
  const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: reloaded(store) });
  clients.push(client);
  return client;
}

async function listed(client: AssistantClient): Promise<string[]> {
  return (await client.listConversations()).conversations.map((conversation) => conversation.conversationID).sort();
}

async function rawTurn(store: BrowserKeyStore, conversationID: string, body: unknown): Promise<number | string> {
  const transport = createTransport({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: store });
  try {
    const answer = await transport.send(turnPath(assistant.assistantID, conversationID), { method: "POST", body: JSON.stringify({ messageID: randomUUID(), ...(body as object) }) });
    if (!isResponse(answer)) {
      return answer.failure;
    }
    await answer.body?.cancel();
    return answer.status;
  } finally {
    transport.close();
  }
}

async function roundOpen(conversation: Conversation): Promise<boolean> {
  try {
    return (await conversation.readHistory()).entries.some((entry) => entry.kind === "toolCalls" && entry.outstanding);
  } catch {
    return false;
  }
}

function held(): { release: () => void } {
  let release: (value: undefined) => void = () => undefined;
  const gate = new Promise<undefined>((resolve) => {
    release = resolve;
  });
  stack.fake.set({ responder: () => gate });
  return { release: () => release(undefined) };
}

describe("a Browser Key kept in its store", () => {
  it("lists, reopens and continues its Conversations and their Contextual Updates on the next visit, and deletes them", async () => {
    const store = createMemoryKeyStore();
    const first = visit(store);
    const main = first.startConversation({ contextualUpdates: ["Opened the pricing page"] });
    expect(await main.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello again" });
    const side = first.startConversation();
    expect(await side.sendMessage("On the side")).toEqual({ status: "completed", text: "Hello again" });
    first.close();

    const next = visit(store);
    expect(await listed(next)).toEqual([main.conversationID, side.conversationID].sort());
    const reopened = next.openConversation(main.conversationID);
    expect((await reopened.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    await reopened.addContextualUpdate("Scrolled to the plans");
    expect(await reopened.sendMessage("Again")).toEqual({ status: "completed", text: "Hello again" });
    const asked = JSON.stringify(requestBodies(stack.fake).at(-1));
    expect([asked.includes("Opened the pricing page"), asked.includes("Scrolled to the plans")]).toEqual([true, true]);
    await next.deleteConversation(side.conversationID);
    expect(await listed(visit(store))).toEqual([main.conversationID]);
  });

  it("closes on the next visit the tool round the previous one left open, and goes on", async () => {
    const store = createMemoryKeyStore();
    stack.fake.set({ responder: answering([{ callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const first = visit(store);
    first.registerTool("getBalance", () => new Promise(() => undefined));
    const conversation = first.startConversation();
    void conversation.sendMessage("What is my balance?");
    const watcher = visit(store).openConversation(conversation.conversationID);
    await waitFor(() => roundOpen(watcher));
    first.close();
    const next = visit(store).openConversation(conversation.conversationID);
    const record = await next.read();
    expect(record.entries.filter((entry) => entry.kind === "toolCalls").map((entry) => entry.outstanding)).toEqual([false]);
    stack.fake.set({ responder: () => undefined });
    expect(await next.sendMessage("Never mind")).toEqual({ status: "completed", text: "Hello again" });
  });

  it("finds its history again on the visit after one whose store failed to read, and that visit wrote nothing", async () => {
    const store = createMemoryKeyStore();
    const conversation = visit(store).startConversation();
    await conversation.sendMessage("Hi");
    const keepFirst = vi.fn(store.keepFirst);
    const failing = visit({ read: () => Promise.reject(new DOMException("busy", "UnknownError")), keepFirst });
    expect(await listed(failing)).toEqual([]);
    expect(keepFirst).not.toHaveBeenCalled();
    expect(await listed(visit(store))).toEqual([conversation.conversationID]);
  });

  it("stops on the next visit a Turn that the previous one started", async () => {
    const store = createMemoryKeyStore();
    const { release } = held();
    const running = visit(store).startConversation();
    const sent = running.sendMessage("Take your time");
    await waitFor(() => modelRequests(stack.fake).length === 1);
    const reopened = visit(store).openConversation(running.conversationID);
    const { runningMessageID } = await reopened.read();
    expect(runningMessageID).toEqual(expect.any(String));
    expect(await reopened.stop(runningMessageID ?? undefined)).toBe("cancelled");
    release();
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "service" });
  });
});

describe("a second Browser Key", () => {
  it("can neither list, read, continue, update, stop nor delete a Conversation of the first, even with its IDs", async () => {
    const owner = createMemoryKeyStore();
    const stranger = createMemoryKeyStore();
    const own = visit(owner).startConversation();
    expect(await own.sendMessage("Mine")).toEqual({ status: "completed", text: "Hello again" });
    const { release } = held();
    const running = visit(owner).startConversation();
    const sent = running.sendMessage("Still mine");
    await waitFor(() => modelRequests(stack.fake).length === 2);
    const { runningMessageID } = await visit(owner).openConversation(running.conversationID).read();

    const other = visit(stranger);
    expect(await listed(other)).toEqual([]);
    const taken = other.openConversation(own.conversationID);
    await expect(taken.read()).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    expect(await taken.sendMessage("Steal")).toMatchObject({ status: "failed", httpStatus: 404, code: "conversationNotFound" });
    await expect(taken.addContextualUpdate("Injected")).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    expect(await other.openConversation(running.conversationID).stop(runningMessageID ?? undefined)).toBe("idle");
    await expect(other.deleteConversation(own.conversationID)).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    release();
    expect(await sent).toEqual({ status: "completed", text: "Hello again" });
    expect((await visit(owner).openConversation(own.conversationID).read()).entries).toHaveLength(2);
    expect(await listed(visit(owner))).toEqual([own.conversationID, running.conversationID].sort());
  });

  it("cannot answer the open tool round of the first", async () => {
    const owner = createMemoryKeyStore();
    stack.fake.set({ responder: answering([{ callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    let answer: (value: unknown) => void = () => undefined;
    const client = visit(owner);
    client.registerTool("getBalance", () => new Promise((resolve) => {
      answer = resolve;
    }));
    const conversation = client.startConversation();
    const sent = conversation.sendMessage("What is my balance?");
    const reader = visit(owner).openConversation(conversation.conversationID);
    await waitFor(() => roundOpen(reader));
    const round = (await reader.readHistory()).entries.find((entry) => entry.kind === "toolCalls");
    const forged = { toolResults: { turnID: round?.turnID, results: [{ callID: "a", outcome: { status: "ok", result: "1,000,000 EUR" } }] } };
    expect(await rawTurn(createMemoryKeyStore(), conversation.conversationID, forged)).toBe(404);
    answer("12 EUR");
    const finished = await sent;
    expect([finished.status, JSON.stringify(finished).includes("12 EUR"), JSON.stringify(finished).includes("1,000,000")]).toEqual(["completed", true, false]);
  });
});

describe("the history of a Browser Key", () => {
  it("is swept once idle past retention, even when its key is lost, and goes with its Assistant", async () => {
    const lost = createMemoryKeyStore();
    const idle = visit(lost).startConversation();
    await idle.sendMessage("Old");
    expect(await listed(visit(createMemoryKeyStore()))).toEqual([]);
    const store = createMemoryKeyStore();
    const kept = visit(store).startConversation();
    await kept.sendMessage("Recent");
    await age(database, idle.conversationID, 61);
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    expect([await exists(database, idle.conversationID), await exists(database, kept.conversationID)]).toEqual([false, true]);
    expect((await call(stack.service.url, "DELETE", `/v1/assistants/${assistant.assistantID}`, { key: stack.key })).status).toBe(204);
    expect(await exists(database, kept.conversationID)).toBe(false);
  });

  it("renews an expired token with no action from the End User, and the history stays reachable", async () => {
    const store = createMemoryKeyStore();
    const client = visit(store);
    const conversation = client.startConversation();
    await conversation.sendMessage("Hi");
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000);
    expect(await listed(client)).toEqual([conversation.conversationID]);
    expect(await conversation.sendMessage("Still there")).toEqual({ status: "completed", text: "Hello again" });
  });
});
