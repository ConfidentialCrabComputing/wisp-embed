import { randomBytes, randomUUID } from "node:crypto";
import { contextualUpdatesPath } from "@usewisp/embed-protocol/contextualUpdate";
import { conversationPath, conversationsPath } from "@usewisp/embed-protocol/conversation";
import { documentPath } from "@usewisp/embed-protocol/document";
import { turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setGeneratedTitle } from "../../src/conversations.js";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { acceptTurn, settleTurn } from "../../src/turnStore.js";
import { call, createTestAssistant, createTestOrganization, operatorToken, testDocument } from "../helpers/api.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { databaseURL, endUserID, linkClerkOrganization, modelRequests, postTurn, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
let database: pg.Pool;
const message = (text: string) => ({ message: { text } });

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 2 });
});

afterAll(async () => {
  await database.end();
});

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

async function tokenFor(endUserID: string, assistantID = stack.assistant.assistantID): Promise<string> {
  return (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID, promptVariables: { plan: "pro" } })).token;
}

async function turn(conversationID: string, body: Record<string, unknown>, options: { token?: string; assistantID?: string } = {}): Promise<{ status: number; text: string }> {
  const assistantID = options.assistantID ?? stack.assistant.assistantID;
  const response = await postTurn(stack.service.url, turnPath(assistantID, conversationID), JSON.stringify(body), options.token ?? (await stack.token()));
  return { status: response.status, text: await response.text() };
}

async function stored(conversationID: string): Promise<{ conversations: number; entries: number; updates: number }> {
  const { rows } = await database.query<{ conversations: number; entries: number; updates: number }>(
    `SELECT (SELECT count(*) FROM conversations WHERE conversation_id = $1)::int AS conversations,
            (SELECT count(*) FROM conversation_entries JOIN conversations USING (conversation_key) WHERE conversation_id = $1)::int AS entries,
            (SELECT count(*) FROM contextual_updates JOIN conversations USING (conversation_key) WHERE conversation_id = $1)::int AS updates`,
    [conversationID],
  );
  return rows[0] ?? { conversations: 0, entries: 0, updates: 0 };
}

async function waitingAdvisoryLocks(): Promise<number> {
  const { rows } = await database.query<{ waiting: number }>("SELECT count(*)::int AS waiting FROM pg_locks WHERE locktype = 'advisory' AND NOT granted");
  return rows[0]?.waiting ?? 0;
}

async function holdingAdvisoryLock<T>(lockKey: string, work: (release: () => Promise<void>) => Promise<T>): Promise<T> {
  const held = await database.connect();
  try {
    await held.query("BEGIN");
    await held.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey]);
    return await work(async () => {
      await held.query("COMMIT");
    });
  } finally {
    held.release();
  }
}

async function setMonthlyLimit(limit: number): Promise<void> {
  await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: limit } });
}

describe("a Conversation created by its first Turn", () => {
  it("is started, continued, listed with a title, read, reopened and deleted through the SDK, with no creation route", async () => {
    stack.fake.set({ titleDeltas: ["Payment links"] });
    const conversation = stack.client.startConversation();
    expect(await stored(conversation.conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
    expect(await conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    expect(await conversation.sendMessage("Second")).toMatchObject({ status: "completed" });
    await waitFor(async () => (await stack.client.listConversations()).conversations.some((summary) => summary.title === "Payment links"));
    const reopened = stack.client.openConversation(conversation.conversationID);
    expect(await reopened.sendMessage("Third")).toMatchObject({ status: "completed" });
    expect((await reopened.read()).entries.map((entry) => entry.kind)).toEqual(Array.from({ length: 3 }, () => ["endUserMessage", "assistantMessage"]).flat());
    await stack.client.deleteConversation(conversation.conversationID);
    await expect(reopened.read()).rejects.toMatchObject({ httpStatus: 404 });
    expect((await call(stack.service.url, "POST", conversationsPath(stack.assistant.assistantID), { key: await stack.token(), body: {} })).status).toBe(404);
  });

  it("reads an absent or false flag as non-creating, true as creating, and refuses any other value, storing nothing", async () => {
    const conversationID = randomUUID();
    expect((await turn(conversationID, { ...message("Hi"), createsConversation: "yes" })).status).toBe(400);
    expect((await turn(conversationID, { ...message("Hi"), createsConversation: 1 })).status).toBe(400);
    expect((await turn(conversationID, message("Hi"))).status).toBe(404);
    expect((await turn(conversationID, { ...message("Hi"), createsConversation: false })).status).toBe(404);
    expect(await stored(conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
    const created = await turn(conversationID, { ...message("Hi"), createsConversation: true, contextualUpdates: ["On the invoices page"] });
    expect([created.status, created.text.includes("turn.completed")]).toEqual([200, true]);
    expect(await stored(conversationID)).toEqual({ conversations: 1, entries: 2, updates: 1 });
  });

  it("refuses a non-UUID id and creating tool results on a missing Conversation as not found, storing nothing", async () => {
    const before = await database.query("SELECT 1 FROM conversations WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(await turn("not-a-uuid", { ...message("Hi"), createsConversation: true })).toMatchObject({ status: 404, text: JSON.stringify({ error: "conversationNotFound" }) });
    const results = { turnID: randomUUID(), results: [{ callID: "c1", outcome: { status: "ok", result: 1 } }] };
    expect((await turn(randomUUID(), { toolResults: results, createsConversation: true, contextualUpdates: ["x"] })).status).toBe(404);
    const after = await database.query("SELECT 1 FROM conversations WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(after.rowCount).toBe(before.rowCount);
  });

  it("never brings a deleted Conversation back for a non-creating Turn", async () => {
    const conversationID = randomUUID();
    await turn(conversationID, { ...message("Hi"), createsConversation: true });
    expect((await call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() })).status).toBe(204);
    expect((await turn(conversationID, message("Again"))).status).toBe(404);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(stack.assistant.assistantID, conversationID), { key: await stack.token(), body: { contextualUpdates: ["x"] } })).status).toBe(404);
    expect(await stored(conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
  });

  it("does not let a document upload bring a deleted Conversation back for a non-creating Turn", async () => {
    const conversationID = randomUUID();
    await turn(conversationID, { ...message("Hi"), createsConversation: true });
    const key = await stack.token();
    expect((await call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key })).status).toBe(204);
    const upload = await serviceFetch(`${stack.service.url}${documentPath(stack.assistant.assistantID, conversationID, randomUUID())}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/octet-stream", "x-document-name": "note.txt" },
      body: Buffer.from("A note"),
    });
    expect(upload.status).toBe(201);
    expect((await turn(conversationID, message("Again"))).status).toBe(404);
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(stack.assistant.assistantID, conversationID), { key, body: { contextualUpdates: ["x"] } })).status).toBe(404);
    expect(await stored(conversationID)).toEqual({ conversations: 1, entries: 0, updates: 0 });
  });

  it("deletes a Conversation whose creating Turn was still being admitted, so that Turn never brings it back", async () => {
    const conversationID = randomUUID();
    const deleted = await holdingAdvisoryLock(stack.organization.organizationID, async (release) => {
      const turning = turn(conversationID, { ...message("Hi"), createsConversation: true });
      await waitFor(async () => (await waitingAdvisoryLocks()) > 0);
      const deleting = call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
      await Promise.race([deleting, new Promise((resolve) => setTimeout(resolve, 500))]);
      await release();
      const [deletion] = await Promise.all([deleting, turning]);
      return deletion.status;
    });
    expect(deleted).toBe(204);
    expect(await stored(conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
    const listed = await call<{ conversations: { conversationID: string }[] }>(stack.service.url, "GET", conversationsPath(stack.assistant.assistantID), { key: await stack.token() });
    expect(listed.body.conversations.map((conversation) => conversation.conversationID)).not.toContain(conversationID);
  });

  it("deletes a Conversation whose document was still being reserved, so that document goes with it", async () => {
    const first = randomUUID();
    await turn(first, { ...message("Hi"), createsConversation: true });
    const { rows } = await database.query<{ end_user_hash: Buffer }>("SELECT end_user_hash FROM conversations WHERE conversation_id = $1", [first]);
    const lockKey = `conversation_documents:${stack.organization.organizationID}:${stack.assistant.assistantID}:${rows[0]?.end_user_hash.toString("hex")}`;
    const conversationID = randomUUID();
    const documentID = randomUUID();
    const key = await stack.token();
    const deleted = await holdingAdvisoryLock(lockKey, async (release) => {
      const uploading = serviceFetch(`${stack.service.url}${documentPath(stack.assistant.assistantID, conversationID, documentID)}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/octet-stream", "x-document-name": "note.txt" },
        body: Buffer.from("A note"),
      });
      await waitFor(async () => (await waitingAdvisoryLocks()) > 0);
      let settled = false;
      const deleting = call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key }).finally(() => {
        settled = true;
      });
      await waitFor(async () => settled || (await waitingAdvisoryLocks()) > 1);
      await release();
      const [deletion] = await Promise.all([deleting, uploading]);
      return deletion.status;
    });
    expect(deleted).toBe(204);
    expect(await stored(conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
    const documents = await database.query("SELECT 1 FROM conversation_documents WHERE document_id = $1", [documentID]);
    expect(documents.rowCount).toBe(0);
  });

  it("runs a creating Turn on a stored Conversation as an ordinary one, keeping its row and title", async () => {
    stack.fake.set({ titleDeltas: [] });
    const conversationID = randomUUID();
    await turn(conversationID, { ...message("Where are my invoices?"), createsConversation: true });
    expect((await turn(conversationID, { ...message("And the totals?"), createsConversation: true })).status).toBe(200);
    expect(await stored(conversationID)).toMatchObject({ conversations: 1, entries: 4 });
    const read = await call<{ title: string }>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
    expect(read.body.title).toBe("Where are my invoices?");
  });

  it("keeps one public id separate under two End Users and two Assistants, each scoped on every route", async () => {
    stack.fake.set({ titleDeltas: [] });
    const conversationID = randomUUID();
    const other = await createTestAssistant(stack.service.url, stack.key);
    const owners = [
      { token: await tokenFor("first-user"), assistantID: stack.assistant.assistantID },
      { token: await tokenFor("second-user"), assistantID: stack.assistant.assistantID },
      { token: await tokenFor("first-user", other.assistantID), assistantID: other.assistantID },
    ];
    for (const owner of owners) {
      expect((await turn(conversationID, { ...message("Hi"), createsConversation: true }, owner)).status).toBe(200);
    }
    expect(await stored(conversationID)).toEqual({ conversations: 3, entries: 6, updates: 0 });
    const [first, second, third] = owners;
    const read = async (owner = first) => call(stack.service.url, "GET", conversationPath(owner?.assistantID ?? "", conversationID), { key: owner?.token });
    const untouched = [await read(second), await read(third)];
    expect((await call(stack.service.url, "POST", contextualUpdatesPath(first?.assistantID ?? "", conversationID), { key: first?.token, body: { contextualUpdates: ["only mine"] } })).status).toBe(204);
    expect((await turn(conversationID, message("More"), first)).status).toBe(200);
    expect((await call(stack.service.url, "DELETE", conversationPath(first?.assistantID ?? "", conversationID), { key: first?.token })).status).toBe(204);
    expect([(await read(first)).status, await read(second), await read(third)]).toEqual([404, ...untouched]);
    expect(await stored(conversationID)).toEqual({ conversations: 2, entries: 4, updates: 0 });
  });

  it("lets one of five simultaneous creating Turns in on a new id, refusing the others while it holds the lease, never failing", async () => {
    stack.fake.set({ frameDelayMs: 30 });
    const conversationID = randomUUID();
    const answers = await Promise.all(Array.from({ length: 5 }, (_unused, index) => turn(conversationID, { ...message(`attempt ${index}`), createsConversation: true })));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect(await stored(conversationID)).toEqual({ conversations: 1, entries: 2, updates: 0 });
    expect(modelRequests(stack.fake)).toHaveLength(1);
  });

  it("rolls back a creating Turn refused by a limit, keeping its Contextual Updates queued in the SDK for the Turn that is accepted", async () => {
    await setMonthlyLimit(1);
    await stack.client.startConversation().sendMessage("Spend it");
    const conversation = stack.client.startConversation({ contextualUpdates: ["On the invoices page"] });
    await conversation.addContextualUpdate("Selected INV-42");
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "limit" });
    expect(await stored(conversation.conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
    await setMonthlyLimit(1_000_000);
    expect(await conversation.sendMessage("Hi again")).toMatchObject({ status: "completed" });
    expect(modelRequests(stack.fake).at(-1)?.body).toMatch(/On the invoices page[\s\S]*Selected INV-42/);
    expect(await stored(conversation.conversationID)).toEqual({ conversations: 1, entries: 2, updates: 2 });
  });

  it("lets neither a late title nor a late settlement of a deleted Conversation write into a replacement with the same id", async () => {
    stack.fake.set({ titleDeltas: [] });
    const conversationID = randomUUID();
    await turn(conversationID, { ...message("Old question"), createsConversation: true });
    const keyOf = async () => (await database.query<{ conversation_key: string; end_user_hash: Buffer }>("SELECT conversation_key, end_user_hash FROM conversations WHERE conversation_id = $1", [conversationID])).rows[0];
    const old = await keyOf();
    await call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
    await turn(conversationID, { ...message("New question"), createsConversation: true });
    const replacement = await keyOf();
    expect(replacement?.conversation_key).not.toBe(old?.conversation_key);
    const scope = { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserHash: old?.end_user_hash ?? Buffer.alloc(32), endUserKey: randomBytes(32), browserKeyDigest: null, holderHash: old?.end_user_hash ?? Buffer.alloc(32), usageGroupHash: null };
    const stale = { conversationID, conversationKey: old?.conversation_key ?? "" };
    await setGeneratedTitle(database, scope, stale, "Stale title");
    expect(await settleTurn(database, scope, stale, { turnID: randomUUID(), messageID: randomUUID() }, { outcome: { kind: "assistantMessage", text: "Late" }, usage: [] })).toBe("deleted");
    const read = await call<{ title: string; entries: unknown[] }>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
    expect([read.status, read.body.title, read.body.entries.length]).toEqual([200, "New question", 2]);
  });

  it("counts and sweeps only the scoped Conversation when another End User or Assistant holds the same public id", async () => {
    const conversationID = randomUUID();
    const brief = await createTestAssistant(stack.service.url, stack.key, testDocument({ retentionMinutes: 15 }));
    const mine = { token: await stack.token(), assistantID: stack.assistant.assistantID };
    for (const text of ["One", "Two", "Three"]) {
      await turn(conversationID, { ...message(text), createsConversation: true }, mine);
    }
    await turn(conversationID, { ...message("Hi"), createsConversation: true }, { token: await tokenFor("another-user") });
    await turn(conversationID, { ...message("Hi"), createsConversation: true }, { token: await tokenFor(endUserID, brief.assistantID), assistantID: brief.assistantID });
    const search = await call<{ conversations: { messageCount: number }[] }>(stack.service.url, "POST", `/v1/assistants/${stack.assistant.assistantID}/end-user-conversations/search`, { key: stack.key, body: { endUserID } });
    expect(search.body.conversations.map((summary) => summary.messageCount)).toEqual([6]);
    await database.query("UPDATE conversations SET last_message_at = now() - interval '1 day' WHERE conversation_id = $1 AND assistant_id = $2", [conversationID, brief.assistantID]);
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    const left = await database.query<{ assistant_id: string }>("SELECT assistant_id FROM conversations WHERE conversation_id = $1", [conversationID]);
    expect(left.rows.map((row) => row.assistant_id)).toEqual([stack.assistant.assistantID, stack.assistant.assistantID]);
  });

  it("keeps one public id separate under two Organizations, and refuses ciphertext moved between Conversations sharing that id", async () => {
    const conversationID = randomUUID();
    const organization = await createTestOrganization(stack.service.url, "Other");
    await linkClerkOrganization(organization.organizationID);
    const elsewhere = await createTestAssistant(stack.service.url, organization.apiKey.key);
    const foreignToken = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: organization.apiKey.key, assistantID: elsewhere.assistantID, endUserID, promptVariables: { plan: "pro" } })).token;
    const foreign = { token: foreignToken, assistantID: elsewhere.assistantID };
    expect((await turn(conversationID, { ...message("Mine"), createsConversation: true })).status).toBe(200);
    expect((await turn(conversationID, { ...message("Theirs"), createsConversation: true }, foreign)).status).toBe(200);
    expect((await database.query("SELECT DISTINCT organization_id FROM conversations WHERE conversation_id = $1", [conversationID])).rowCount).toBe(2);
    const neighbour = await tokenFor("neighbour");
    await turn(conversationID, { ...message("Neighbour"), createsConversation: true }, { token: neighbour });
    await database.query(
      `UPDATE conversation_entries SET content = (
         SELECT e.content FROM conversation_entries e JOIN conversations c USING (conversation_key) WHERE c.conversation_id = $1 AND c.assistant_id = $2 AND c.end_user_hash <> $3 AND e.sequence = 1)
       WHERE sequence = 1 AND conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1 AND assistant_id = $2 AND end_user_hash = $3)`,
      [conversationID, stack.assistant.assistantID, (await database.query<{ end_user_hash: Buffer }>("SELECT end_user_hash FROM conversations WHERE conversation_id = $1 AND assistant_id = $2 ORDER BY created_at LIMIT 1", [conversationID, stack.assistant.assistantID])).rows[0]?.end_user_hash],
    );
    const mine = await call(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
    const theirs = await call<{ entries: { text: string }[] }>(stack.service.url, "GET", conversationPath(elsewhere.assistantID, conversationID), { key: foreignToken });
    expect([mine.status, mine.body, theirs.status, theirs.body.entries[0]?.text]).toEqual([500, { error: "storedDataIntegrity" }, 200, "Theirs"]);
  });

  it("rolls back the Conversation a creating Turn inserted when its acceptance throws", async () => {
    const conversationID = randomUUID();
    await turn(randomUUID(), { ...message("Hi"), createsConversation: true });
    const { rows } = await database.query<{ end_user_hash: Buffer }>("SELECT end_user_hash FROM conversations WHERE assistant_id = $1 LIMIT 1", [stack.assistant.assistantID]);
    const scope = { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserHash: rows[0]?.end_user_hash ?? Buffer.alloc(32), endUserKey: randomBytes(32), browserKeyDigest: null, holderHash: rows[0]?.end_user_hash ?? Buffer.alloc(32), usageGroupHash: null };
    const input = { kind: "message" as const, text: "Hi", images: [], documentIDs: [], provisionalTitle: "Hi", messageID: randomUUID(), contextualUpdates: ["x"], createsConversation: true };
    const failing = { limits: { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 2, imageBytes: 1, imagesPerMessage: 1 }, holdSeconds: 60, liveTurns: () => ({ endUser: 0, assistantTurnIDs: [] }), admit: () => undefined, readsImages: false, linkRefusal: undefined, prepare: () => {
      throw new Error("assembly failed");
    } };
    await expect(acceptTurn(database, scope, conversationID, input, failing)).rejects.toThrow("assembly failed");
    expect(await stored(conversationID)).toEqual({ conversations: 0, entries: 0, updates: 0 });
  });
});
