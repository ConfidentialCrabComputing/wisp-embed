import { randomUUID } from "node:crypto";
import { browserKeyHeader, generateBrowserKey, signProof } from "@usewisp/embed-protocol/browserKey";
import { fromB64u } from "@usewisp/embed-protocol/channelBytes";
import { conversationsPath } from "@usewisp/embed-protocol/conversation";
import { realtimeChunkPath } from "@usewisp/embed-protocol/realtimeDictation";
import { createMemoryKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveKey, holderHash } from "../../src/rootKey.js";
import { sealSessionToken, sessionTokenPurpose } from "../../src/sessionTokens.js";
import { call, createTestAssistant, testDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import type { TestChannel } from "../helpers/fakeEnclave.js";
import { mintSessionToken } from "../helpers/sealed.js";
import { databaseURL, endUserID, modelRequests, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
let assistant: TestAssistant;
const clients: AssistantClient[] = [];
const limits = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2 };

beforeEach(async () => {
  stack = await startStack();
  stack.fake.set({ deltas: ["Hello from your browser"] });
  assistant = await createTestAssistant(stack.service.url, stack.key, testDocument({ access: "browserKey", limits }));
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

function browser(store: BrowserKeyStore, endUser = endUserID, assistantID = assistant.assistantID): AssistantClient {
  const getSessionToken = () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID: endUser, promptVariables: { plan: "pro" } });
  const client = createAssistantClient({ serviceURL: stack.service.url, assistantID, verification: "off", getSessionToken, browserKey: true, browserKeyStore: store });
  clients.push(client);
  return client;
}

async function listed(client: AssistantClient): Promise<string[]> {
  return (await client.listConversations()).conversations.map((conversation) => conversation.conversationID).sort();
}

function held(): { release: () => void } {
  let release: (value: undefined) => void = () => undefined;
  const gate = new Promise<undefined>((resolve) => {
    release = resolve;
  });
  stack.fake.set({ responder: () => gate });
  return { release: () => release(undefined) };
}

let counter = 0;

async function sealed(channel: TestChannel, method: string, path: string, headers: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }> {
  counter += 1;
  const reply = await exchange(channel, counter, { method, path, headers });
  let body: Record<string, unknown> = {};
  if (reply.text !== "") {
    body = JSON.parse(reply.text) as Record<string, unknown>;
  }
  return { status: reply.head.status, body };
}

async function requestProof(pair: CryptoKeyPair, channel: TestChannel): Promise<string> {
  return signProof(pair, "request", fromB64u(channel.channelID) ?? new Uint8Array(0), assistant.assistantID);
}

describe("a browserKey Assistant", () => {
  it("keeps each browser's Conversations from a fresh token of the same End User in another browser", async () => {
    const owner = createMemoryKeyStore();
    const own = browser(owner).startConversation({ contextualUpdates: ["Opened the invoices"] });
    expect(await own.sendMessage("Mine")).toEqual({ status: "completed", text: "Hello from your browser" });
    const { release } = held();
    const running = browser(owner).startConversation();
    const sent = running.sendMessage("Still mine");
    await waitFor(() => modelRequests(stack.fake).length === 2);
    const { runningMessageID } = await browser(owner).openConversation(running.conversationID).read();

    const other = browser(createMemoryKeyStore());
    expect(await listed(other)).toEqual([]);
    const taken = other.openConversation(own.conversationID);
    await expect(taken.read()).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    expect(await taken.sendMessage("Steal")).toMatchObject({ status: "failed", httpStatus: 404, code: "conversationNotFound" });
    await expect(taken.addContextualUpdate("Injected")).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    await expect(taken.prepareDocument(new Blob(["Planted"]), "planted.txt")).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    expect(await other.openConversation(running.conversationID).stop(runningMessageID ?? undefined)).toBe("idle");
    await expect(other.deleteConversation(own.conversationID)).rejects.toMatchObject({ httpStatus: 404, code: "conversationNotFound" });
    expect(await browser(createMemoryKeyStore()).startConversation({ conversationID: own.conversationID }).sendMessage("Same ID")).toMatchObject({ status: "failed", httpStatus: 404, code: "conversationNotFound" });
    release();
    expect(await sent).toEqual({ status: "completed", text: "Hello from your browser" });
    expect(await listed(browser(owner))).toEqual([own.conversationID, running.conversationID].sort());
    expect((await browser(owner).openConversation(own.conversationID).read()).entries).toHaveLength(2);
  });

  it("answers two browsers of one End User at once, and counts their usage as one End User's", async () => {
    const { release } = held();
    const first = browser(createMemoryKeyStore()).startConversation().sendMessage("From the laptop");
    const second = browser(createMemoryKeyStore()).startConversation().sendMessage("From the phone");
    await waitFor(() => modelRequests(stack.fake).length === 2);
    release();
    expect(await Promise.all([first, second])).toEqual([
      { status: "completed", text: "Hello from your browser" },
      { status: "completed", text: "Hello from your browser" },
    ]);
    const { rows } = await database.query<{ hashes: number; digests: number }>(
      "SELECT count(DISTINCT end_user_hash)::int AS hashes, count(DISTINCT browser_key_digest)::int AS digests FROM conversations WHERE assistant_id = $1",
      [assistant.assistantID],
    );
    const usage = await database.query<{ hashes: number }>("SELECT count(DISTINCT end_user_hash)::int AS hashes FROM usage_records WHERE assistant_id = $1 AND kind = 'turn'", [assistant.assistantID]);
    expect([rows[0], usage.rows[0]]).toEqual([{ hashes: 1, digests: 2 }, { hashes: 1 }]);
  });

  it("counts concurrent Turns by End User across browsers", async () => {
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "one-at-a-time", access: "browserKey", limits: { ...limits, concurrentTurnsPerEndUser: 1 } }));
    const { release } = held();
    const first = browser(createMemoryKeyStore(), endUserID, assistantID).startConversation().sendMessage("First");
    await waitFor(() => modelRequests(stack.fake).length === 1);
    expect(await browser(createMemoryKeyStore(), endUserID, assistantID).startConversation().sendMessage("Second")).toMatchObject({ status: "limit" });
    release();
    expect(await first).toMatchObject({ status: "completed" });
  });

  it("keeps apart two End Users who share one browser, and stores no digest that links them", async () => {
    const shared = createMemoryKeyStore();
    const alice = browser(shared, "alice").startConversation();
    await alice.sendMessage("Alice here");
    const bob = browser(shared, "bob").startConversation();
    await bob.sendMessage("Bob here");
    expect(await listed(browser(shared, "alice"))).toEqual([alice.conversationID]);
    expect(await listed(browser(shared, "bob"))).toEqual([bob.conversationID]);
    const { rows } = await database.query<{ digests: number }>("SELECT count(DISTINCT browser_key_digest)::int AS digests FROM conversations WHERE conversation_id = ANY($1::uuid[])", [[alice.conversationID, bob.conversationID]]);
    expect(rows[0]?.digests).toBe(2);
  });

  it("lets the backend search and erase an End User's Conversations in every browser", async () => {
    const laptop = browser(createMemoryKeyStore()).startConversation();
    await laptop.sendMessage("Laptop");
    const phone = browser(createMemoryKeyStore()).startConversation();
    await phone.sendMessage("Phone");
    const base = `/v1/assistants/${assistant.assistantID}/end-user-conversations`;
    const found = await call<{ conversations: { conversationID: string }[] }>(stack.service.url, "POST", `${base}/search`, { key: stack.key, body: { endUserID } });
    expect(found.body.conversations.map((conversation) => conversation.conversationID).sort()).toEqual([laptop.conversationID, phone.conversationID].sort());
    expect((await call(stack.service.url, "POST", `${base}/delete`, { key: stack.key, body: { endUserID } })).body).toEqual({ deletedCount: 2 });
  });

  it("binds sealed records to the browser's key, so a record moved to another browser's Conversation fails its check", async () => {
    const owner = browser(createMemoryKeyStore()).startConversation();
    await owner.sendMessage("Sealed for the laptop");
    const thief = createMemoryKeyStore();
    const target = browser(thief).startConversation();
    await target.sendMessage("Sealed for the phone");
    const { rows } = await database.query<{ conversation_id: string; conversation_key: string; end_user_hash: Buffer; browser_key_digest: Buffer | null; holder_hash: Buffer }>(
      "SELECT conversation_id, conversation_key, end_user_hash, browser_key_digest, holder_hash FROM conversations WHERE assistant_id = $1 OR conversation_id = $2",
      [assistant.assistantID, stack.conversation.conversationID],
    );
    for (const row of rows) {
      expect(row.holder_hash).toEqual(holderHash(row.end_user_hash, row.browser_key_digest));
    }
    const keyOf = (conversationID: string) => rows.find((row) => row.conversation_id === conversationID)?.conversation_key;
    await database.query("UPDATE conversation_entries SET content = (SELECT content FROM conversation_entries WHERE conversation_key = $1 AND sequence = 1) WHERE conversation_key = $2 AND sequence = 1", [keyOf(owner.conversationID), keyOf(target.conversationID)]);
    await expect(browser(thief).openConversation(target.conversationID).read()).rejects.toMatchObject({ httpStatus: 500, code: "storedDataIntegrity" });
  });

  it("refuses a client without browserKey with browserKeyRequired, and says why", async () => {
    const getSessionToken = () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: assistant.assistantID, endUserID, promptVariables: { plan: "pro" } });
    const outdated = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", getSessionToken });
    clients.push(outdated);
    await expect(outdated.listConversations()).rejects.toMatchObject({ httpStatus: 401, code: "browserKeyRequired" });
    const channel = await openChannel(stack.service.url);
    const { token } = await getSessionToken();
    const listing = await sealed(channel, "GET", conversationsPath(assistant.assistantID), { authorization: `Bearer ${token}` });
    expect(listing).toMatchObject({ status: 401, body: { error: "browserKeyRequired", message: expect.stringContaining("browserKey: true") } });
  });

  it("refuses a token without keyBound with unauthenticated, with or without a proof", async () => {
    const channel = await openChannel(stack.service.url);
    const subject = { organizationID: stack.organization.organizationID, assistantID: assistant.assistantID, endUserID, promptVariables: { plan: "pro" } };
    const { token } = sealSessionToken(deriveKey(rootKey, sessionTokenPurpose), subject, Math.floor(Date.now() / 1000));
    const list = (headers: Record<string, string>) => sealed(channel, "GET", conversationsPath(assistant.assistantID), { authorization: `Bearer ${token}`, ...headers });
    expect(await list({})).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    expect(await list({ [browserKeyHeader]: await requestProof(await generateBrowserKey(), channel) })).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
  });

  it("needs a Browser Key's proof on the realtime dictation routes, which run without the database", async () => {
    const channel = await openChannel(stack.service.url);
    const { token } = await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: assistant.assistantID, endUserID, promptVariables: { plan: "pro" } });
    const chunk = realtimeChunkPath(assistant.assistantID, randomUUID(), randomUUID(), 0);
    const send = (headers: Record<string, string>) => sealed(channel, "PUT", chunk, { authorization: `Bearer ${token}`, ...headers });
    expect(await send({})).toMatchObject({ status: 401, body: { error: "browserKeyRequired" } });
    expect(await send({ [browserKeyHeader]: "not a proof" })).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    const proven = await send({ [browserKeyHeader]: await requestProof(await generateBrowserKey(), channel) });
    expect(proven.status).not.toBe(401);
  });
});

describe("the browserKey access mode", () => {
  it("is set at creation, kept by a replacement without it, never changed, and takes Prompt Variables but no public access switch", async () => {
    const path = `/v1/assistants/${assistant.assistantID}`;
    const read = await call<TestAssistant>(stack.service.url, "GET", path, { key: stack.key });
    expect(read.body.document).toMatchObject({ access: "browserKey", prompt: { variables: ["plan"] } });
    expect(read.body.document).not.toHaveProperty("publicAccess");
    const renamed = testDocument({ name: "renamed", limits });
    expect(await call(stack.service.url, "PUT", path, { key: stack.key, body: renamed })).toMatchObject({ status: 200, body: { document: { name: "renamed", access: "browserKey" } } });
    for (const access of ["endUser", "noBackend"]) {
      expect(await call(stack.service.url, "PUT", path, { key: stack.key, body: { ...renamed, access } })).toMatchObject({ status: 409, body: { error: "accessModeImmutable" } });
    }
    const switched = await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ access: "browserKey", publicAccess: false, limits }) });
    expect(switched).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
  });

  it("refuses a client that would mint its own token with a Browser Key", async () => {
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off", browserKeyStore: createMemoryKeyStore() });
    clients.push(client);
    await expect(client.capabilities()).rejects.toMatchObject({ reason: "refused", httpStatus: 409, code: "sessionTokenRequired" });
  });
});
