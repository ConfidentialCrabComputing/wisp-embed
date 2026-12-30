import { randomUUID } from "node:crypto";
import { conversationPath } from "@usewisp/embed-protocol/conversation";
import type { ConversationRecord } from "@usewisp/embed-protocol/conversation";
import { turnCancelPath, turnPath } from "@usewisp/embed-protocol/turn";
import type { TurnCancelResponse } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { databaseURL, modelRequests, postTurn, startStack, unlinkClerkOrganization, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { clientTools, toolCallReply } from "../helpers/tools.js";

let stack: Stack;
let database: pg.Pool;
const oneAtATime = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 1 };
const message = (text: string) => ({ messageID: randomUUID(), message: { text }, createsConversation: true });

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 3 });
});

afterAll(async () => {
  await database.end();
});

beforeEach(async () => {
  stack = await startStack({ stallTimeoutMs: 20_000 });
  await useDocument({});
});

afterEach(async () => {
  await stack.close();
});

async function useDocument(overrides: Record<string, unknown>): Promise<void> {
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ limits: oneAtATime, ...overrides }) });
}

async function turn(conversationID: string, body: Record<string, unknown>): Promise<Response> {
  return postTurn(stack.service.url, turnPath(stack.assistant.assistantID, conversationID), JSON.stringify(body), await stack.token());
}

async function cancel(conversationID: string, messageID: string): Promise<{ status: number; body: TurnCancelResponse }> {
  return call<TurnCancelResponse>(stack.service.url, "POST", turnCancelPath(stack.assistant.assistantID, conversationID), { key: await stack.token(), body: { messageID } });
}

async function read(conversationID: string): Promise<{ status: number; body: ConversationRecord }> {
  return call<ConversationRecord>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, conversationID), { key: await stack.token() });
}

async function until(response: Response, marker: string): Promise<{ seen: string; rest: () => Promise<string>; leave: () => Promise<void> }> {
  const reader = (response.body ?? new ReadableStream<Uint8Array>()).getReader();
  const decoder = new TextDecoder();
  let seen = "";
  while (!seen.includes(marker)) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    seen += decoder.decode(value, { stream: true });
  }
  const rest = async () => {
    let text = seen;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        return text;
      }
      text += decoder.decode(value, { stream: true });
    }
  };
  return { seen, rest, leave: () => reader.cancel() };
}

function kinds(entries: ConversationRecord["entries"]): unknown[] {
  return entries.map((entry) => {
    if (entry.kind === "turnFailed") {
      return [entry.kind, entry.reason, entry.partialText ?? null];
    }
    return entry.kind;
  });
}

async function settled(conversationID: string): Promise<void> {
  await waitFor(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { rows } = await database.query<{ count: string }>("SELECT count(*) FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID]);
    return Number(rows[0]?.count) >= 2;
  }, 300);
}

async function usageRows(turnID: string): Promise<{ kind: string; estimated: boolean }[]> {
  const { rows } = await database.query<{ kind: string; estimated: boolean }>("SELECT kind, estimated FROM usage_records WHERE turn_id = $1", [turnID]);
  return rows;
}

describe("a Stop on a running Turn", () => {
  it("after its first text stores the partial text as cancelled, meters it once and lets the next Turn in at once", async () => {
    stack.fake.set({ scenario: "stall", deltas: ["MARKER-PARTIAL "] });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await until(await turn(conversationID, body), "text.delta");
    expect(await cancel(conversationID, body.messageID)).toEqual(expect.objectContaining({ status: 200, body: { state: "cancelled" } }));
    const text = await running.rest();
    expect(text).toContain('"failure":{"reason":"cancelled"}');
    const stored = await read(conversationID);
    expect([stored.body.runningMessageID, kinds(stored.body.entries)]).toEqual([null, ["endUserMessage", ["turnFailed", "cancelled", "MARKER-PARTIAL "]]]);
    expect(await usageRows(stored.body.entries[0]?.turnID ?? "")).toEqual([{ kind: "turn", estimated: true }]);
    stack.fake.set({ scenario: "reply", deltas: ["Next"] });
    expect(await (await turn(randomUUID(), message("Other"))).text()).toContain("turn.completed");
  });

  it("before its first text stores the cancellation without partial text", async () => {
    stack.fake.set({ scenario: "stall", deltas: [] });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await until(await turn(conversationID, body), "turn.started");
    await waitFor(() => modelRequests(stack.fake).length === 1);
    expect((await cancel(conversationID, body.messageID)).body).toEqual({ state: "cancelled" });
    expect(await running.rest()).not.toContain("text.delta");
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", ["turnFailed", "cancelled", null]]);
  });

  it("while the model streams calls emits no tool.call and stores no round", async () => {
    stack.fake.set({ frameDelayMs: 300, responder: () => toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"cur', 'rency":', '"EUR"}'] }]) });
    await useDocument({ clientTools });
    const conversationID = randomUUID();
    const body = message("Balance?");
    const running = await until(await turn(conversationID, body), "turn.started");
    await waitFor(() => modelRequests(stack.fake).length === 1);
    expect((await cancel(conversationID, body.messageID)).body).toEqual({ state: "cancelled" });
    const text = await running.rest();
    expect([text.includes("tool.call"), text.includes('"reason":"cancelled"')]).toEqual([false, true]);
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", ["turnFailed", "cancelled", null]]);
  });

  it("repeated answers cancelled again, and a Stop after the outcome answers finished", async () => {
    stack.fake.set({ scenario: "stall", deltas: ["Half"] });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await until(await turn(conversationID, body), "text.delta");
    const [first, second] = await Promise.all([cancel(conversationID, body.messageID), cancel(conversationID, body.messageID)]);
    expect([first.body, second.body]).toEqual([{ state: "cancelled" }, { state: "cancelled" }]);
    await running.rest();
    expect((await cancel(conversationID, body.messageID)).body).toEqual({ state: "cancelled" });
    stack.fake.set({ scenario: "reply", deltas: ["Done"] });
    const done = message("Again");
    expect(await (await turn(conversationID, done)).text()).toContain("turn.completed");
    expect((await cancel(conversationID, done.messageID)).body).toEqual({ state: "finished" });
  });

  it("answers settlementFailed when the cancelled outcome cannot be stored", async () => {
    stack.fake.set({ scenario: "stall", deltas: ["Half"] });
    const conversationID = randomUUID();
    const body = message("Hi");
    const running = await until(await turn(conversationID, body), "text.delta");
    const { rows } = await database.query<{ key: string }>("SELECT conversation_key::text AS key FROM conversations WHERE conversation_id = $1", [conversationID]);
    const key = rows[0]?.key ?? "";
    await database.query(`CREATE FUNCTION refuse_entries_${key}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.conversation_key = ${key} THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await database.query(`CREATE TRIGGER refuse_entries_${key} BEFORE INSERT ON conversation_entries FOR EACH ROW EXECUTE FUNCTION refuse_entries_${key}()`);
    try {
      expect(await cancel(conversationID, body.messageID)).toMatchObject({ status: 500, body: { error: "settlementFailed" } });
      await running.rest();
    } finally {
      await database.query(`DROP TRIGGER refuse_entries_${key} ON conversation_entries`);
      await database.query(`DROP FUNCTION refuse_entries_${key}()`);
    }
  });

  it("refuses a cancellation body over 1 KB before reading it", async () => {
    const refused = await call(stack.service.url, "POST", turnCancelPath(stack.assistant.assistantID, randomUUID()), { key: await stack.token(), body: { messageID: randomUUID(), padding: "x".repeat(2_048) } });
    expect(refused).toMatchObject({ status: 413, body: { error: "payloadTooLarge" } });
  });

  it("that names an older message never stops the Turn running now", async () => {
    stack.fake.set({ scenario: "reply", deltas: ["Done"] });
    const conversationID = randomUUID();
    const older = message("First");
    await (await turn(conversationID, older)).text();
    stack.fake.set({ frameDelayMs: 100, deltas: ["one ", "two ", "three"] });
    const newer = message("Second");
    const running = await until(await turn(conversationID, newer), "turn.started");
    expect((await cancel(conversationID, older.messageID)).body).toEqual({ state: "finished" });
    expect((await cancel(conversationID, randomUUID())).body).toEqual({ state: "notRunning" });
    expect(await running.rest()).toContain("turn.completed");
  });
});

describe("a Stop sent before its Turn arrives", () => {
  it("forbids that message id, every time it arrives, without storing anything", async () => {
    const conversationID = randomUUID();
    const body = message("Late");
    expect((await cancel(conversationID, body.messageID)).body).toEqual({ state: "notRunning" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const refused = await turn(conversationID, body);
      expect([refused.status, await refused.json()]).toEqual([409, { error: "turnCancelled" }]);
    }
    expect((await read(conversationID)).status).toBe(404);
    expect(modelRequests(stack.fake)).toEqual([]);
    expect(await (await turn(conversationID, message("Other"))).text()).toContain("turn.completed");
  });
});

describe("a Client Tool round stopped in the browser", () => {
  it("closes the round with its results and a cancelled outcome, without a model call, a limit or a hold", async () => {
    stack.fake.set({ responder: () => toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    await useDocument({ clientTools });
    const conversationID = randomUUID();
    const round = await (await turn(conversationID, message("Balance?"))).text();
    const roundTurnID = /"turnID":"([^"]+)"/.exec(round)?.[1] ?? "";
    await useDocument({ clientTools, limits: { tokensPerEndUserPerDay: 1, concurrentTurnsPerEndUser: 1 } });
    const calls = modelRequests(stack.fake).length;
    const results = { messageID: randomUUID(), toolResults: { turnID: roundTurnID, results: [{ callID: "c1", outcome: { status: "cancelled", message: "Stopped by the End User" } }], cancelled: true } };
    const text = await (await turn(conversationID, results)).text();
    expect([text.includes("turn.started"), text.includes('"reason":"cancelled"'), text.includes("turn.limit")]).toEqual([true, true, false]);
    expect(modelRequests(stack.fake).length).toBe(calls);
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", "toolCalls", "toolResults", ["turnFailed", "cancelled", null]]);
    expect((await cancel(conversationID, results.messageID)).body).toEqual({ state: "cancelled" });
    const { rows } = await database.query("SELECT 1 FROM usage_holds WHERE turn_id = $1", [/"turnID":"([^"]+)"/.exec(text)?.[1] ?? randomUUID()]);
    expect(rows).toEqual([]);
  });

  it("answers cancelled results with their cancellation and no model call even when the Organization's link stopped verifying", async () => {
    stack.fake.set({ responder: () => toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    await useDocument({ clientTools });
    const conversationID = randomUUID();
    const round = await (await turn(conversationID, message("Balance?"))).text();
    const roundTurnID = /"turnID":"([^"]+)"/.exec(round)?.[1] ?? "";
    await unlinkClerkOrganization(stack.organization.organizationID);
    const calls = modelRequests(stack.fake).length;
    const results = { messageID: randomUUID(), toolResults: { turnID: roundTurnID, results: [{ callID: "c1", outcome: { status: "cancelled", message: "Stopped by the End User" } }], cancelled: true } };
    const text = await (await turn(conversationID, results)).text();
    expect([text.includes("turn.started"), text.includes('"reason":"cancelled"')]).toEqual([true, true]);
    expect(modelRequests(stack.fake).length).toBe(calls);
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", "toolCalls", "toolResults", ["turnFailed", "cancelled", null]]);
  });

  it("keeps the results of a results Turn whose message id was cancelled before it arrived, and closes the round as cancelled", async () => {
    stack.fake.set({ responder: () => toolCallReply([{ callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    await useDocument({ clientTools });
    const conversationID = randomUUID();
    const round = await (await turn(conversationID, message("Balance?"))).text();
    const roundTurnID = /"turnID":"([^"]+)"/.exec(round)?.[1] ?? "";
    const calls = modelRequests(stack.fake).length;
    const results = { messageID: randomUUID(), toolResults: { turnID: roundTurnID, results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] } };
    expect((await cancel(conversationID, results.messageID)).body).toEqual({ state: "notRunning" });
    const text = await (await turn(conversationID, results)).text();
    expect([text.includes("turn.started"), text.includes('"reason":"cancelled"')]).toEqual([true, true]);
    expect(modelRequests(stack.fake).length).toBe(calls);
    const { entries } = (await read(conversationID)).body;
    expect(kinds(entries)).toEqual(["endUserMessage", "toolCalls", "toolResults", ["turnFailed", "cancelled", null]]);
    expect(entries[2]).toMatchObject({ results: [{ callID: "c1", outcome: { status: "ok", result: { balance: 42 } } }] });
  });
});

describe("an Assistant that cancels on disconnect", () => {
  it("cancels a Turn whose browser left once 5 s pass without a recovery read", { timeout: 30_000 }, async () => {
    await useDocument({ cancelOnDisconnect: true });
    stack.fake.set({ scenario: "stall", deltas: ["Left "] });
    const conversationID = randomUUID();
    const body = message("Hi");
    await (await until(await turn(conversationID, body), "text.delta")).leave();
    const left = performance.now();
    await settled(conversationID);
    expect(performance.now() - left).toBeGreaterThan(4_500);
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", ["turnFailed", "cancelled", "Left "]]);
  });

  it("keeps a Turn that the browser recovers within the grace period, then cancels it once the reads stop", { timeout: 40_000 }, async () => {
    await useDocument({ cancelOnDisconnect: true });
    stack.fake.set({ scenario: "stall", deltas: ["Kept "] });
    const conversationID = randomUUID();
    const body = message("Hi");
    await (await until(await turn(conversationID, body), "text.delta")).leave();
    for (let poll = 0; poll < 5; poll += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect((await read(conversationID)).body.runningMessageID).toBe(body.messageID);
    }
    const stopped = performance.now();
    await settled(conversationID);
    expect(performance.now() - stopped).toBeGreaterThan(2_500);
    expect(kinds((await read(conversationID)).body.entries)).toEqual(["endUserMessage", ["turnFailed", "cancelled", "Kept "]]);
  });

  it("is off by default: a Turn whose browser left keeps running for recovery", { timeout: 30_000 }, async () => {
    stack.fake.set({ scenario: "stall", deltas: ["Recover "] });
    const conversationID = randomUUID();
    const body = message("Hi");
    await (await until(await turn(conversationID, body), "text.delta")).leave();
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect((await read(conversationID)).body.runningMessageID).toBe(body.messageID);
    expect((await cancel(conversationID, body.messageID)).body).toEqual({ state: "cancelled" });
  });
});
