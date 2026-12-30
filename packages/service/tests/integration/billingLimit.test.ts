import { randomUUID } from "node:crypto";
import { conversationPath } from "@usewisp/embed-protocol/conversation";
import { documentPath } from "@usewisp/embed-protocol/document";
import { turnCancelPath, turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { reserveDocument } from "../../src/documentStore.js";
import { acceptTurn } from "../../src/turnStore.js";
import { undoTurn } from "../../src/turnUndo.js";
import { usageScope, utcBounds } from "../../src/usageLedger.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, testDocument } from "../helpers/api.js";
import { invoicePNG } from "../helpers/images.js";
import { databaseURL, endUserID, modelRequests, postTurn, rawFrames, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { serviceFetch } from "../helpers/sealed.js";
import { clientTools, toolCallReply } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const resetsAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function refuse(code: string, extra: Record<string, unknown> = {}): void {
  stack.fake.set({ responder: () => ({ status: 402, body: JSON.stringify({ error: { type: "insufficient_quota", code, message: "No allowance left", ...extra } }) }) });
}

function refuseOnRelease(): () => void {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  stack.fake.set({
    responder: async () => {
      await held;
      return { status: 402, body: JSON.stringify({ error: { type: "insufficient_quota", code: "quota_exhausted", resetsAt } }) };
    },
  });
  return release;
}

function answer(): void {
  stack.fake.set({ responder: () => undefined });
}

async function stored(conversationID: string): Promise<Record<string, unknown[]>> {
  const key = "(SELECT conversation_key FROM conversations WHERE conversation_id = $1)";
  const query = async (sql: string) => (await database.query(sql, [conversationID])).rows;
  return {
    conversation: await query('SELECT title, last_message_at::text AS "lastMessageAt", opened_by_upload AS "openedByUpload" FROM conversations WHERE conversation_id = $1'),
    entries: await query(`SELECT sequence, content FROM conversation_entries WHERE conversation_key = ${key} ORDER BY sequence`),
    images: await query(`SELECT sequence, position FROM conversation_images WHERE conversation_key = ${key} ORDER BY sequence, position`),
    updates: await query(`SELECT sequence, content FROM contextual_updates WHERE conversation_key = ${key} ORDER BY sequence`),
    documents: await query(`SELECT document_id AS "documentID", state, sequence, position FROM conversation_documents WHERE conversation_key = ${key} ORDER BY document_id`),
  };
}

async function ledger(): Promise<{ holds: unknown[]; records: unknown[] }> {
  const organizationID = stack.organization.organizationID;
  return {
    holds: (await database.query("SELECT turn_id FROM usage_holds WHERE organization_id = $1", [organizationID])).rows,
    records: (await database.query("SELECT turn_id FROM usage_records WHERE organization_id = $1 AND kind = 'turn'", [organizationID])).rows,
  };
}

async function nextMonth(): Promise<string | undefined> {
  return (await database.query<{ monthEnd: Date }>(`SELECT month_end AS "monthEnd" FROM (${utcBounds}) b`)).rows[0]?.monthEnd.toISOString();
}

function endUserMessageTexts(): string[] {
  const body = JSON.parse(modelRequests(stack.fake).at(-1)?.body ?? "{}") as { messages: { role: string; content: unknown }[] };
  return body.messages.filter((message) => message.role === "user").map((message) => JSON.stringify(message.content));
}

describe("a Turn the Organization's Wisp billing refuses", () => {
  it("ends as a limit at event 1, and nothing of a creating message, its image and its Contextual Updates stays stored", async () => {
    const conversation = stack.client.startConversation({ contextualUpdates: ["On the invoices page"] });
    refuse("quota_exhausted", { window: "monthly", resetsAt });
    const outcome = await conversation.sendMessage("Pay the Kestrel invoice", { contextualUpdates: ["Scrolled to the totals"], images: [new Blob([invoicePNG], { type: "image/png" })] });
    expect(outcome).toEqual({ status: "limit", scope: "organizationMonth", retryAt: resetsAt });
    expect(await stored(conversation.conversationID)).toEqual({ conversation: [], entries: [], images: [], updates: [], documents: [] });
    expect(await ledger()).toEqual({ holds: [], records: [] });
    const conversationID = randomUUID();
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify({ message: { text: "Hi" }, createsConversation: true }), await stack.token());
    const text = await response.text();
    expect(text.startsWith(":\n\n")).toBe(true);
    expect(rawFrames(text)).toEqual([{ eventID: "1", event: { seq: 1, kind: "turn.limit", scope: "organizationMonth", retryAt: resetsAt } }]);
    answer();
    expect(await conversation.sendMessage("Pay the Kestrel invoice")).toMatchObject({ status: "completed" });
    expect((await conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
  });

  it("takes back a message of a Conversation that already holds an exchange, gives its document back, and answers it when it is sent again", async () => {
    const { conversation } = stack;
    stack.fake.set({ titleDeltas: ["Greeting"] });
    expect(await conversation.sendMessage("Hello", { contextualUpdates: ["On the home page"] })).toMatchObject({ status: "completed" });
    await waitFor(async () => (await stack.client.listConversations()).conversations[0]?.title === "Greeting");
    const notes = await conversation.prepareDocument(new Blob([Buffer.from("Kestrel owes 120 EUR")]), "notes.txt");
    const before = await stored(conversation.conversationID);
    refuse("balance_required");
    const earliest = await nextMonth();
    const outcome = await conversation.sendMessage("Read my notes", { documents: [notes], contextualUpdates: ["On the notes page"] });
    const latest = await nextMonth();
    expect([earliest, latest].map((retryAt) => ({ status: "limit", scope: "organizationMonth", retryAt }))).toContainEqual(outcome);
    expect(await stored(conversation.conversationID)).toEqual(before);
    expect(before.documents).toMatchObject([{ state: "ready", sequence: null }]);
    answer();
    expect(await conversation.sendMessage("Read my notes", { documents: [notes] })).toMatchObject({ status: "completed" });
    expect(endUserMessageTexts().filter((text) => text.includes("Read my notes"))).toHaveLength(1);
    expect(endUserMessageTexts().join("\n")).toContain("Kestrel owes 120 EUR");
    expect((await stored(conversation.conversationID)).documents).toMatchObject([{ state: "sent" }]);
  });

  it("counts the documents of a running message as unsent, so an upload meanwhile cannot take the End User past 20 once billing gives them back", async () => {
    const { conversation } = stack;
    expect(await conversation.sendMessage("Hello")).toMatchObject({ status: "completed" });
    const notes = await conversation.prepareDocument(new Blob([Buffer.from("Kestrel owes 120 EUR")]), "notes.txt");
    const { rows } = await database.query<{ conversationKey: string }>('SELECT conversation_key AS "conversationKey" FROM conversations WHERE conversation_id = $1', [conversation.conversationID]);
    for (let index = 1; index < 20; index += 1) {
      await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [rows[0]?.conversationKey, randomUUID(), stack.organization.organizationID]);
    }
    const release = refuseOnRelease();
    const sending = conversation.sendMessage("Read my notes", { documents: [notes] });
    await waitFor(async () => (await conversation.read()).runningMessageID !== null);
    const upload = await serviceFetch(`${stack.service.url}${documentPath(stack.assistant.assistantID, conversation.conversationID, randomUUID())}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${await stack.token()}`, "content-type": "application/octet-stream", "x-document-name": "more.txt" },
      body: Uint8Array.from(Buffer.from("more")),
    });
    expect([upload.status, await upload.json()]).toEqual([409, { error: "tooManyUnsentDocuments" }]);
    release();
    expect(await sending).toMatchObject({ status: "limit" });
    const counted = await database.query<{ unsent: number }>("SELECT count(*)::int AS unsent FROM conversation_documents WHERE conversation_key = $1 AND state <> 'sent'", [rows[0]?.conversationKey]);
    expect(counted.rows[0]?.unsent).toBe(20);
  });

  it("counts a running message's document once while its admission waits, so the End User's twentieth upload still goes through", async () => {
    const { conversation } = stack;
    expect(await conversation.sendMessage("Hello")).toMatchObject({ status: "completed" });
    const notes = await conversation.prepareDocument(new Blob([Buffer.from("Kestrel owes 120 EUR")]), "notes.txt");
    const { rows } = await database.query<{ conversationKey: string }>('SELECT conversation_key AS "conversationKey" FROM conversations WHERE conversation_id = $1', [conversation.conversationID]);
    for (let index = 1; index < 19; index += 1) {
      await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [rows[0]?.conversationKey, randomUUID(), stack.organization.organizationID]);
    }
    const release = refuseOnRelease();
    const holder = await database.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM conversations WHERE conversation_id = $1 FOR UPDATE", [conversation.conversationID]);
      const pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      const sending = conversation.sendMessage("Read my notes", { documents: [notes] });
      await waitFor(async () => (await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rowCount === 1);
      const elsewhere = randomUUID();
      const upload = serviceFetch(`${stack.service.url}${documentPath(stack.assistant.assistantID, elsewhere, randomUUID())}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${await stack.token()}`, "content-type": "application/octet-stream", "x-document-name": "twentieth.txt" },
        body: Uint8Array.from(Buffer.from("twentieth")),
      });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await holder.query("ROLLBACK");
      expect((await upload).status).toBe(201);
      release();
      expect(await sending).toMatchObject({ status: "limit" });
    } finally {
      release();
      await holder.query("ROLLBACK").catch(() => undefined);
      holder.release();
    }
  });

  it("leaves a Conversation a document upload opened absent until its first message is answered", async () => {
    const conversation = stack.client.startConversation();
    const notes = await conversation.prepareDocument(new Blob([Buffer.from("Draft")]), "draft.txt");
    const opened = await stored(conversation.conversationID);
    refuse("not_entitled", { window: "monthly", resetsAt });
    expect(await conversation.sendMessage("Read the draft", { documents: [notes] })).toMatchObject({ status: "limit" });
    expect(await stored(conversation.conversationID)).toEqual(opened);
    expect(opened.conversation).toMatchObject([{ lastMessageAt: null, openedByUpload: true }]);
    const read = await call(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversation.conversationID), { key: await stack.token() });
    expect(read.status).toBe(404);
    answer();
    expect(await conversation.sendMessage("Read the draft", { documents: [notes] })).toMatchObject({ status: "completed" });
  });

  it("keeps a refused results Turn's results, as at a limit, and releases its hold", async () => {
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    stack.fake.set({ responder: () => toolCallReply([{ callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const opened = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Balance?" }, createsConversation: true }), await stack.token())).text());
    const turnID = (opened[0]?.event as unknown as { turnID: string }).turnID;
    const release = refuseOnRelease();
    const body = { toolResults: { turnID, results: [{ callID: "a", outcome: { status: "ok", result: "12 EUR" } }] } };
    const sending = postTurn(stack.service.url, path, JSON.stringify(body), await stack.token());
    await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    release();
    const frames = rawFrames(await (await sending).text());
    expect(frames.map((frame) => frame.event)).toEqual([{ seq: 1, kind: "turn.limit", scope: "organizationMonth", retryAt: resetsAt }]);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    expect((await ledger()).holds).toEqual([]);
  });

  it("forgets that a message id was undone once a later results Turn with that id stores its results, even when a limit refuses it", async () => {
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
    const { conversationID } = stack.conversation;
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const round = async (text: string, createsConversation: boolean) => {
      stack.fake.set({ responder: () => toolCallReply([{ callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
      const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text }, createsConversation }), await stack.token())).text());
      return (frames[0]?.event as unknown as { turnID: string }).turnID;
    };
    const messageID = randomUUID();
    const results = (turnID: string) => JSON.stringify({ messageID, toolResults: { turnID, results: [{ callID: "a", outcome: { status: "ok", result: "12 EUR" } }] } });
    const first = await round("Balance?", true);
    refuse("quota_exhausted");
    expect(rawFrames(await (await postTurn(stack.service.url, path, results(first), await stack.token())).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
    const second = await round("Again?", false);
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools, limits: { tokensPerEndUserPerDay: 1, concurrentTurnsPerEndUser: 1 } }) });
    expect(rawFrames(await (await postTurn(stack.service.url, path, results(second), await stack.token())).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
    const stop = await call(stack.service.url, "POST", turnCancelPath(stack.assistant.assistantID, conversationID), { key: await stack.token(), body: { messageID } });
    expect(stop.body).toEqual({ state: "notRunning" });
  });

  it("charges nothing when billing refuses the shorter retry of a request the provider found too long, since neither call streamed", async () => {
    const { conversation } = stack;
    expect(await conversation.sendMessage("Hello")).toMatchObject({ status: "completed" });
    expect(await conversation.sendMessage("Hello again")).toMatchObject({ status: "completed" });
    const before = await ledger();
    let calls = 0;
    stack.fake.set({
      responder: () => {
        calls += 1;
        if (calls === 1) {
          return { status: 400, body: `{"error":{"message":"This model's maximum context length is 16384 tokens. However, your prompt contains at least 16385 input tokens."}}` };
        }
        return { status: 402, body: JSON.stringify({ error: { type: "insufficient_quota", code: "quota_exhausted", resetsAt } }) };
      },
    });
    expect(await conversation.sendMessage("Too long")).toEqual({ status: "limit", scope: "organizationMonth", retryAt: resetsAt });
    expect(calls).toBe(2);
    expect(await ledger()).toEqual(before);
  });

  it("answers a Stop of the refused message as finished, as after any ended Turn, and lets that message id run again", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    const { conversationID } = stack.conversation;
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const messageID = randomUUID();
    const release = refuseOnRelease();
    const sending = postTurn(stack.service.url, path, JSON.stringify({ messageID, message: { text: "Refused" } }), await stack.token());
    await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
    release();
    expect(rawFrames(await (await sending).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
    const stop = await call(stack.service.url, "POST", turnCancelPath(stack.assistant.assistantID, conversationID), { key: await stack.token(), body: { messageID } });
    expect(stop).toMatchObject({ status: 200, body: { state: "finished" } });
    answer();
    const again = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ messageID, message: { text: "Refused" } }), await stack.token())).text());
    expect(again.map((frame) => frame.event.kind).at(-1)).toBe("turn.completed");
  });

  it("answers a Stop that waits behind the undo as finished", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    const { conversationID } = stack.conversation;
    const messageID = randomUUID();
    const release = refuseOnRelease();
    const sending = postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify({ messageID, message: { text: "Refused" } }), await stack.token());
    await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
    const holder = await database.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM conversations WHERE conversation_id = $1 FOR UPDATE", [conversationID]);
      const pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
      release();
      await waitFor(async () => (await database.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid])).rowCount === 1);
      const stop = call(stack.service.url, "POST", turnCancelPath(stack.assistant.assistantID, conversationID), { key: await stack.token(), body: { messageID } });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await holder.query("ROLLBACK");
      expect(rawFrames(await (await sending).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
      expect(await stop).toMatchObject({ status: 200, body: { state: "finished" } });
    } finally {
      holder.release();
    }
  });

  it("answers a Stop by the latest Turn of a message id that ran more than once, a cancelled one or a refused one", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    const { conversationID } = stack.conversation;
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const cancelPath = turnCancelPath(stack.assistant.assistantID, conversationID);
    const messageID = randomUUID();
    const body = JSON.stringify({ messageID, message: { text: "Again" } });
    const stopNow = async () => (await call(stack.service.url, "POST", cancelPath, { key: await stack.token(), body: { messageID } })).body;
    const runAndStop = async () => {
      refuseOnRelease();
      const sending = postTurn(stack.service.url, path, body, await stack.token());
      await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
      expect(await stopNow()).toEqual({ state: "cancelled" });
      await (await sending).text();
    };
    await runAndStop();
    refuse("quota_exhausted");
    expect(rawFrames(await (await postTurn(stack.service.url, path, body, await stack.token())).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
    expect(await stopNow()).toEqual({ state: "finished" });
    await runAndStop();
    expect(await stopNow()).toEqual({ state: "cancelled" });
  });

  it("ends as conversationDeleted, not as a limit, when the Conversation is deleted while the refused Turn runs", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    const release = refuseOnRelease();
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const sending = postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" } }), await stack.token());
    await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
    const erased = await call<{ deletedCount: number }>(stack.service.url, "POST", `/v1/assistants/${stack.assistant.assistantID}/end-user-conversations/delete`, { key: stack.key, body: { endUserID } });
    expect(erased.body).toEqual({ deletedCount: 1 });
    release();
    expect(rawFrames(await (await sending).text()).map((frame) => frame.event)).toEqual([
      { seq: 1, kind: "turn.started", turnID: expect.any(String) },
      { seq: 2, kind: "turn.failed", failure: { reason: "conversationDeleted" } },
    ]);
    expect((await ledger()).holds).toEqual([]);
  });

  it("ends a refused first message as conversationDeleted when its new Conversation is deleted while it runs", async () => {
    const release = refuseOnRelease();
    const conversationID = randomUUID();
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const sending = postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" }, createsConversation: true }), await stack.token());
    await waitFor(async () => (await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [conversationID])).rowCount === 1);
    const erased = await call<{ deletedCount: number }>(stack.service.url, "POST", `/v1/assistants/${stack.assistant.assistantID}/end-user-conversations/delete`, { key: stack.key, body: { endUserID, conversationIDs: [conversationID] } });
    expect(erased.body).toEqual({ deletedCount: 1 });
    release();
    expect(rawFrames(await (await sending).text()).map((frame) => frame.event)).toEqual([
      { seq: 1, kind: "turn.started", turnID: expect.any(String) },
      { seq: 2, kind: "turn.failed", failure: { reason: "conversationDeleted" } },
    ]);
    expect((await ledger()).holds).toEqual([]);
  });

  it("hides only the running message when its message id was used before", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    const [first] = (await stack.conversation.read()).entries;
    const release = refuseOnRelease();
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const sending = postTurn(stack.service.url, path, JSON.stringify({ messageID: first?.messageID, message: { text: "Again" } }), await stack.token());
    await waitFor(async () => (await stack.conversation.read()).runningMessageID !== null);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    release();
    expect(rawFrames(await (await sending).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
  });

  it("fails the Turn as modelUnavailable, and keeps it, when a 402 with a billing code is not wisp-proxy's billing refusal", async () => {
    stack.fake.set({ responder: () => ({ status: 402, body: JSON.stringify({ error: { type: "billing_error", code: "quota_exhausted", message: "Out of credits" } }) }) });
    expect(await stack.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "turnFailed"]);
  });

  it("fails the Turn as modelUnavailable, and keeps it, when billing could not answer", async () => {
    refuse("billing_unavailable");
    expect(await stack.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "turnFailed"]);
  });

  it("does not show the message of a running Turn until the proxy accepted it", async () => {
    const release = refuseOnRelease();
    const conversationID = randomUUID();
    const token = await stack.token();
    const messageID = randomUUID();
    const sending = postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify({ messageID, message: { text: "Hi" }, createsConversation: true }), token);
    const read = () => call<{ entries: unknown[]; runningMessageID: string | null }>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: token });
    await waitFor(async () => (await read()).body.runningMessageID === messageID);
    expect((await read()).body.entries).toEqual([]);
    release();
    expect(rawFrames(await (await sending).text()).map((frame) => frame.event.kind)).toEqual(["turn.limit"]);
    expect((await read()).status).toBe(404);
  });
});

describe("undoing an admitted Turn", () => {
  async function acceptedCreation(): Promise<{ scope: ReturnType<typeof usageScope>; conversationID: string; accepted: Extract<Awaited<ReturnType<typeof acceptTurn>>, { state: "accepted" }> }> {
    const keyring = createKeyring(rootKey);
    const scope = usageScope(keyring, { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
    const conversationID = randomUUID();
    const input = { kind: "message" as const, text: "Hi", images: [], documentIDs: [], provisionalTitle: "Hi", messageID: randomUUID(), contextualUpdates: ["Opened"], createsConversation: true };
    const settings = { limits: { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 2 }, holdSeconds: 60, liveTurns: () => ({ endUser: 0, assistantTurnIDs: [] }), admit: () => undefined, readsImages: true, prepare: () => ({ assembled: undefined, holdTokens: 50 }), linkRefusal: undefined };
    const accepted = await acceptTurn(database, scope, conversationID, input, settings);
    if (accepted.state !== "accepted") {
      throw new Error(accepted.state);
    }
    return { scope, conversationID, accepted };
  }

  it("counts a running message's document once when the reservation sees it still unsent", async () => {
    const { scope, conversationID, accepted } = await acceptedCreation();
    const ready = randomUUID();
    await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [accepted.conversationKey, ready, scope.organizationID]);
    for (let index = 1; index < 19; index += 1) {
      await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [accepted.conversationKey, randomUUID(), scope.organizationID]);
    }
    const context = { ...scope, conversationID };
    const running = () => [{ conversationID, documentID: ready }, { conversationID: randomUUID(), documentID: randomUUID() }];
    expect(await reserveDocument(database, { ...context, documentID: randomUUID() }, running)).toMatchObject({ kind: "reserved" });
    expect(await reserveDocument(database, { ...context, documentID: randomUUID() }, running)).toEqual({ kind: "tooManyUnsentDocuments" });
  });

  it("ends a retried undo as deleted when its earlier attempt deleted the new Conversation but did not commit", async () => {
    const { scope, conversationID, accepted } = await acceptedCreation();
    const conversation = { conversationID, conversationKey: accepted.conversationKey };
    const failingCommit = {
      connect: async () => {
        const client = await database.connect();
        const query = async (sql: string, values?: unknown[]) => {
          if (sql === "COMMIT") {
            throw new Error("Connection terminated");
          }
          return client.query(sql, values);
        };
        return Object.assign(Object.create(client) as pg.PoolClient, { query, release: (error?: Error) => client.release(error) });
      },
    };
    const deletions: string[] = [];
    await expect(undoTurn(failingCommit, scope, conversation, accepted.opening, resetsAt, deletions)).rejects.toThrow("Connection terminated");
    expect(deletions).toHaveLength(1);
    expect((await stored(conversationID)).conversation).toHaveLength(1);
    await database.query("DELETE FROM conversations WHERE conversation_id = $1", [conversationID]);
    expect(await undoTurn(database, scope, conversation, accepted.opening, resetsAt, deletions)).toEqual({ kind: "deleted" });
  });

  it("ends a retried undo as deleted when its committed attempt kept the new Conversation and a deletion removed it after", async () => {
    const { scope, conversationID, accepted } = await acceptedCreation();
    await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [accepted.conversationKey, randomUUID(), scope.organizationID]);
    const conversation = { conversationID, conversationKey: accepted.conversationKey };
    const deletions: string[] = [];
    expect(await undoTurn(database, scope, conversation, accepted.opening, resetsAt, deletions)).toEqual({ kind: "limit", retryAt: resetsAt });
    await database.query("DELETE FROM conversations WHERE conversation_id = $1", [conversationID]);
    expect(await undoTurn(database, scope, conversation, accepted.opening, resetsAt, deletions)).toEqual({ kind: "deleted" });
  });

  it("keeps a Conversation it inserted as an upload leaves it when a document reached it meanwhile, and changes nothing when run again", async () => {
    const { scope, conversationID, accepted } = await acceptedCreation();
    const documentID = randomUUID();
    await database.query("INSERT INTO conversation_documents (conversation_key, document_id, organization_id, state) VALUES ($1, $2, $3, 'processing')", [accepted.conversationKey, documentID, scope.organizationID]);
    const conversation = { conversationID, conversationKey: accepted.conversationKey };
    const deletions: string[] = [];
    expect(await undoTurn(database, scope, conversation, accepted.opening, resetsAt, deletions)).toEqual({ kind: "limit", retryAt: resetsAt });
    const after = await stored(conversationID);
    expect(after).toMatchObject({ conversation: [{ lastMessageAt: null, openedByUpload: true }], entries: [], updates: [], documents: [{ documentID, state: "processing" }] });
    const earliest = await nextMonth();
    const again = await undoTurn(database, scope, conversation, accepted.opening, "2026-01-01T00:00:00.000Z", deletions);
    expect([earliest, await nextMonth()].map((retryAt) => ({ kind: "limit", retryAt }))).toContainEqual(again);
    expect(await stored(conversationID)).toEqual(after);
  });
});
