import { randomUUID } from "node:crypto";
import { conversationPath } from "@usewisp/embed-protocol/conversation";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { databaseURL, modelRequests, postTurn, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { answering, clientTools } from "../helpers/tools.js";

let stack: Stack;
let database: pg.Pool;
const message = (text: string, extra: Record<string, unknown> = {}) => ({ messageID: randomUUID(), message: { text }, createsConversation: true, ...extra });

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 3 });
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

async function turn(conversationID: string, body: Record<string, unknown>): Promise<Response> {
  return postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify(body), await stack.token());
}

async function read(conversationID: string): Promise<{ status: number; body: ConversationRecord }> {
  return call<ConversationRecord>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, soFar: string, marker: string): Promise<string> {
  const decoder = new TextDecoder();
  let text = soFar;
  while (!text.includes(marker)) {
    const chunk = await reader.read();
    if (chunk.done) {
      return text;
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
  return text;
}

async function untilModelCalled(count = 1): Promise<void> {
  await waitFor(() => modelRequests(stack.fake).length >= count);
}

describe("the Turn running on a Conversation", () => {
  it("is named by its message id on every read from its acceptance until its outcome is stored, and that id is on every entry it wrote", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const conversationID = randomUUID();
    const body = message("Hi");
    const reader = (await turn(conversationID, body)).body?.getReader();
    if (!reader) {
      throw new Error("The Turn has no body");
    }
    const started = await readUntil(reader, "", "turn.started");
    expect(started).toContain("turn.started");
    const during = await read(conversationID);
    expect([during.status, during.body.runningMessageID, during.body.entries.map((entry) => [entry.kind, entry.messageID])]).toEqual([200, body.messageID, [["endUserMessage", body.messageID]]]);
    expect(await readUntil(reader, started, "turn.completed")).toContain("turn.completed");
    const after = await read(conversationID);
    expect([after.body.runningMessageID, after.body.entries.map((entry) => [entry.kind, entry.messageID])]).toEqual([
      null,
      [
        ["endUserMessage", body.messageID],
        ["assistantMessage", body.messageID],
      ],
    ]);
  });

  it("is never read with its opening stored but not named running, nor named running beside its outcome, by reads racing acceptance and settlement", { timeout: 60_000 }, async () => {
    const conversationID = randomUUID();
    const seen: { running: string | null; kinds: string[]; messageIDs: (string | undefined)[] }[] = [];
    let done = false;
    const reading = async () => {
      while (!done) {
        const answer = await read(conversationID);
        if (answer.status === 200) {
          seen.push({ running: answer.body.runningMessageID, kinds: answer.body.entries.map((entry) => entry.kind), messageIDs: answer.body.entries.map((entry) => entry.messageID) });
        }
      }
    };
    const readers = Array.from({ length: 4 }, reading);
    for (let index = 0; index < 12; index += 1) {
      await (await turn(conversationID, message(`Race ${index}`))).text();
    }
    done = true;
    await Promise.all(readers);
    const torn = seen.filter(({ running, kinds, messageIDs }) => {
      const last = messageIDs.at(-1);
      if (kinds.at(-1) === "endUserMessage") {
        return running !== last;
      }
      return running !== null && running === last;
    });
    expect([seen.length > 12, torn]).toEqual([true, []]);
  });

  it("stores a results Turn's own message id on its results and the answer to them", async () => {
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
    stack.fake.set({ responder: answering([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const conversationID = randomUUID();
    const first = message("Balance?");
    expect(await (await turn(conversationID, first)).text()).toContain("turn.toolResultsRequired");
    const round = (await read(conversationID)).body.entries.at(-1);
    const results = { messageID: randomUUID(), toolResults: { turnID: round?.turnID, results: [{ callID: "c1", outcome: { status: "ok", result: 42 } }] } };
    expect(await (await turn(conversationID, results)).text()).toContain("turn.completed");
    expect((await read(conversationID)).body.entries.map((entry) => [entry.kind, entry.messageID])).toEqual([
      ["endUserMessage", first.messageID],
      ["toolCalls", first.messageID],
      ["toolResults", results.messageID],
      ["assistantMessage", results.messageID],
    ]);
  });

  it("refuses another Turn, even one with the same message id, without clearing the running one's note, and refuses a non-creating Turn on a missing Conversation as not found", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const conversationID = randomUUID();
    const body = message("First");
    const running = await turn(conversationID, body);
    const copy = await turn(conversationID, body);
    expect([copy.status, await copy.json()]).toEqual([409, { error: "turnInProgress" }]);
    expect((await read(conversationID)).body.runningMessageID).toBe(body.messageID);
    const missing = randomUUID();
    expect((await turn(missing, message("Elsewhere", { createsConversation: false }))).status).toBe(404);
    expect(await running.text()).toContain("turn.completed");
    expect(await (await turn(missing, message("Now"))).text()).toContain("turn.completed");
    expect(modelRequests(stack.fake)).toHaveLength(2);
  });

  it("reads as empty and running while the Turn that creates it runs after its deletion, then as not found, never recreated; a non-creating Turn's deleted Conversation reads as not found at once", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await turn(conversationID, body);
    const acceptedAt = Date.now();
    expect((await call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() })).status).toBe(204);
    const deleted = await read(conversationID);
    expect([deleted.status, deleted.body.runningMessageID, deleted.body.entries, deleted.body.title, deleted.body.lastMessageAt]).toEqual([200, body.messageID, [], null, null]);
    expect(Math.abs(Date.parse(deleted.body.createdAt) - acceptedAt)).toBeLessThan(2_000);
    expect(await running.text()).toContain("conversationDeleted");
    expect((await read(conversationID)).status).toBe(404);
    const stored = randomUUID();
    expect(await (await turn(stored, message("One"))).text()).toContain("turn.completed");
    const second = await turn(stored, message("Two", { createsConversation: false }));
    await call(stack.service.url, "DELETE", conversationPath(stack.assistant.assistantID, stored), { key: await stack.token() });
    expect((await read(stored)).status).toBe(404);
    expect((await turn(stored, message("Three", { createsConversation: false }))).status).toBe(404);
    expect(await second.text()).toContain("conversationDeleted");
    expect((await database.query("SELECT 1 FROM conversations WHERE conversation_id = ANY($1)", [[conversationID, stored]])).rowCount).toBe(0);
  });

  it("stays named through valid edits of the database, and a read of tampered ciphertext fails", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await turn(conversationID, body);
    await database.query("DELETE FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID]);
    await database.query("UPDATE conversations SET last_message_at = now() - interval '1 hour' WHERE conversation_id = $1", [conversationID]);
    const edited = await read(conversationID);
    expect([edited.body.runningMessageID, edited.body.entries]).toEqual([body.messageID, []]);
    await running.text();
    await database.query("UPDATE conversation_entries SET content = set_byte(content, 40, get_byte(content, 40) # 1) WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID]);
    const tampered = await read(conversationID);
    expect([tampered.status, tampered.body]).toEqual([500, { error: "storedDataIntegrity" }]);
  });

  it("counts the End User's Turns running on other Conversations, from memory, against concurrentTurnsPerEndUser", async () => {
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 1 } }) });
    stack.fake.set({ frameDelayMs: 60 });
    const running = await turn(randomUUID(), message("First"));
    const other = randomUUID();
    expect(await (await turn(other, message("Second"))).text()).toContain('"scope":"concurrentTurns"');
    expect((await read(other)).status).toBe(404);
    await running.text();
    expect(await (await turn(other, message("Second again"))).text()).toContain("turn.completed");
  });
});

describe("a Turn that cannot end normally", () => {
  it("stops at TURN_MAX, stores what it streamed as partial text with the failure, and lets the next Turn in", { timeout: 30_000 }, async () => {
    const short = await startStack({ turnMaxMs: 600, stallTimeoutMs: 10_000 });
    try {
      short.fake.set({ scenario: "stall", deltas: ["MARKER-PARTIAL ", "half an"] });
      const conversationID = randomUUID();
      const started = performance.now();
      const path = turnPath(short.assistant.assistantID, conversationID);
      const text = await (await postTurn(short.service.url, path, JSON.stringify(message("Hi")), await short.token())).text();
      expect([text.includes("turn.failed"), performance.now() - started < 5_000]).toEqual([true, true]);
      const stored = await call<ConversationRecord>(short.service.url, "GET", conversationPath(short.assistant.assistantID, conversationID), { key: await short.token() });
      expect([stored.body.runningMessageID, stored.body.entries.map(({ kind, ...rest }) => [kind, "partialText" in rest && rest.partialText])]).toEqual([
        null,
        [
          ["endUserMessage", false],
          ["turnFailed", "MARKER-PARTIAL half an"],
        ],
      ]);
      short.fake.set({ scenario: "reply" });
      expect(await (await postTurn(short.service.url, path, JSON.stringify(message("Again")), await short.token())).text()).toContain("turn.completed");
    } finally {
      await short.close();
    }
  });

  it("whose outcome store is refused outright ends without a terminal event, is no longer named running, and lets the next Turn in", { timeout: 40_000 }, async () => {
    stack.fake.set({ frameDelayMs: 200 });
    const conversationID = randomUUID();
    const running = await turn(conversationID, message("Hi"));
    await untilModelCalled();
    const { rows } = await database.query<{ conversation_key: string }>("SELECT conversation_key FROM conversations WHERE conversation_id = $1", [conversationID]);
    const conversationKey = Number(rows[0]?.conversation_key);
    const name = `refuse_outcome_${conversationKey}`;
    await database.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
    await database.query(`CREATE TRIGGER ${name} BEFORE INSERT ON conversation_entries FOR EACH ROW WHEN (NEW.conversation_key = ${conversationKey}) EXECUTE FUNCTION ${name}()`);
    try {
      const text = await running.text();
      expect([text.includes("turn.completed"), text.includes("turn.failed")]).toEqual([false, false]);
    } finally {
      await database.query(`DROP TRIGGER ${name} ON conversation_entries`);
      await database.query(`DROP FUNCTION ${name}()`);
    }
    const after = await read(conversationID);
    expect([after.body.runningMessageID, after.body.entries.map((entry) => entry.kind)]).toEqual([null, ["endUserMessage"]]);
    stack.fake.set({ frameDelayMs: 0 });
    expect(await (await turn(conversationID, message("Again"))).text()).toContain("turn.completed");
  });

  it("whose outcome store fails ends without a terminal event, is no longer named running, and lets the next Turn in", { timeout: 40_000 }, async () => {
    stack.fake.set({ frameDelayMs: 200 });
    const conversationID = randomUUID();
    const running = await turn(conversationID, message("Hi"));
    await untilModelCalled();
    const holder = await database.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM conversations WHERE conversation_id = $1 FOR UPDATE", [conversationID]);
      const text = await running.text();
      expect([text.includes("turn.completed"), text.includes("turn.failed")]).toEqual([false, false]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    const after = await read(conversationID);
    expect([after.body.runningMessageID, after.body.entries.map((entry) => entry.kind)]).toEqual([null, ["endUserMessage"]]);
    stack.fake.set({ frameDelayMs: 0 });
    expect(await (await turn(conversationID, message("Again"))).text()).toContain("turn.completed");
    expect((await read(conversationID)).body.entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "endUserMessage", "assistantMessage"]);
  });
});
