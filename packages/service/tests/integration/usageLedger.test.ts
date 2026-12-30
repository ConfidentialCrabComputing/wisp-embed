import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { createKeyring } from "../../src/rootKey.js";
import { reserveTitle, titleHoldTokens } from "../../src/titles.js";
import { acceptTurn, settleTurn } from "../../src/turnStore.js";
import { recordUsage, usageScope } from "../../src/usageLedger.js";
import type { Refusal } from "../helpers/fakeProxy.js";
import { databaseURL, endUserID, postTurn, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { textReply } from "../helpers/tools.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });

interface LedgerRow {
  turn_id: string;
  kind: string;
  attempt: number;
  assistant_id: string;
  end_user_hash: Buffer;
  model_id: string;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  estimated: boolean;
}

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

async function ledger(): Promise<LedgerRow[]> {
  const { rows } = await database.query<LedgerRow>("SELECT * FROM usage_records WHERE organization_id = $1 ORDER BY created_at, kind DESC", [stack.organization.organizationID]);
  return rows;
}

function scope() {
  return usageScope(createKeyring(rootKey), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
}

describe("the usage ledger", () => {
  it("gets one scoped row for a Turn's model call before its terminal event, and one for the title call once it settles", async () => {
    const atEnd: Promise<number>[] = [];
    const outcome = await stack.conversation.sendMessage("Hi", {
      onEvent: (event) => {
        if (event.kind === "turn.completed") {
          atEnd.push(ledger().then((rows) => rows.filter((row) => row.kind === "turn").length));
        }
      },
    });
    expect(outcome).toMatchObject({ status: "completed" });
    expect(await Promise.all(atEnd)).toEqual([1]);
    await waitFor(async () => (await ledger()).length === 2);
    const [turn, title] = await ledger();
    const expected = { assistant_id: stack.assistant.assistantID, end_user_hash: scope().endUserHash, model_id: "fake-model", input_tokens: 10, cached_input_tokens: 0, output_tokens: 2, estimated: false };
    expect(turn).toMatchObject({ kind: "turn", attempt: 0, ...expected });
    expect(title).toMatchObject({ kind: "title", attempt: 0, turn_id: turn?.turn_id, ...expected });
    expect(Object.keys(turn ?? {}).sort()).toEqual(["assistant_id", "attempt", "cached_input_tokens", "created_at", "end_user_hash", "estimated", "input_tokens", "kind", "model_id", "organization_id", "output_tokens", "seconds", "turn_id", "usage_group_hash"]);
    expect((await database.query("SELECT 1 FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID])).rows).toEqual([]);
  });

  it("keeps one row per model call when its insert is retried", async () => {
    const record = { turnID: randomUUID(), kind: "turn" as const, attempt: 0, modelID: "fake-model", inputTokens: 5, cachedInputTokens: 1, outputTokens: 3, estimated: false };
    await recordUsage(database, scope(), [record]);
    await recordUsage(database, scope(), [{ ...record, inputTokens: 999 }]);
    expect((await ledger()).map((row) => row.input_tokens)).toEqual([5]);
  });

  it("records cached input as part of the input, as reported", async () => {
    stack.fake.set({ responder: () => [...textReply("Cached"), { data: { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 } } } }] });
    expect(await stack.conversation.sendMessage("Again")).toMatchObject({ status: "completed" });
    expect((await ledger())[0]).toMatchObject({ input_tokens: 50, cached_input_tokens: 40, output_tokens: 5, estimated: false });
  });

  it("gets a flagged estimate for a call that streamed without a usage report, or broke, and the Turn without a report fails", async () => {
    stack.fake.set({ scenario: "noUsage" });
    expect(await stack.conversation.sendMessage("No usage")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service" });
    stack.fake.set({ scenario: "dropMidStream" });
    expect(await stack.conversation.sendMessage("Broken")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service" });
    const rows = await ledger();
    expect(rows.map((row) => [row.kind, row.estimated, row.output_tokens])).toEqual([
      ["turn", true, 4],
      ["turn", true, 4],
    ]);
    expect(rows.every((row) => row.input_tokens > 100)).toBe(true);
  });

  it("gets nothing, and the Turn fails without a limit, when the proxy refuses for quota, rate or an upstream failure", async () => {
    const refusals: [number, string][] = [
      [402, "proxyQuota"],
      [429, "proxyRateLimited"],
      [400, "proxyRejected"],
    ];
    for (const [status] of refusals) {
      stack.fake.set({ responder: () => ({ status, body: JSON.stringify({ error: { type: "insufficient_quota", code: "plan_limit" } }) }) });
      expect(await stack.conversation.sendMessage(`Refused ${status}`)).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    }
    stack.fake.set({ responder: undefined, scenario: "unavailable" });
    expect(await stack.conversation.sendMessage("Upstream")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(await ledger()).toEqual([]);
  });

  it("outlives the Conversation it came from", async () => {
    expect(await stack.conversation.sendMessage("Remember")).toMatchObject({ status: "completed" });
    await waitFor(async () => (await ledger()).length === 2);
    await stack.client.deleteConversation(stack.conversation.conversationID);
    expect((await ledger()).map((row) => row.kind)).toEqual(["turn", "title"]);
  });

  it("holds tokens for the title call until its row takes their place", async () => {
    stack.fake.set({ titleFailure: "slow" });
    expect(await stack.conversation.sendMessage("Title me")).toMatchObject({ status: "completed" });
    const [turn] = await ledger();
    const holds = async () => (await database.query<{ turn_id: string; tokens: number }>("SELECT turn_id, tokens FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID])).rows;
    expect(await holds()).toEqual([{ turn_id: turn?.turn_id, tokens: titleHoldTokens({ question: "Title me", answer: "Hello world" }) }]);
    await vi.waitFor(async () => expect(await ledger()).toHaveLength(2), { timeout: 8_000, interval: 100 });
    expect(await holds()).toEqual([]);
    expect((await ledger())[1]).toMatchObject({ kind: "title", turn_id: turn?.turn_id, estimated: false });
  });

  it("reserves a title once when an attempt that committed without an answer is retried, even when the caps leave no room for a second hold", async () => {
    const turnID = randomUUID();
    const limits = { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 100 };
    expect(await reserveTitle(database, scope(), turnID, 90, limits)).toBe(true);
    expect(await reserveTitle(database, scope(), turnID, 90, limits)).toBe(true);
    expect(await reserveTitle(database, scope(), randomUUID(), 90, limits)).toBe(false);
    expect((await database.query("SELECT turn_id, tokens FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID])).rows).toEqual([{ turn_id: turnID, tokens: 90 }]);
  });

  it("settles a Turn whose earlier settlement committed without an answer as stored, not expired, and counts its usage once", async () => {
    const owner = scope();
    const input = { kind: "message" as const, text: "Twice", images: [], documentIDs: [], provisionalTitle: "Twice", messageID: randomUUID(), contextualUpdates: [], createsConversation: true };
    const accepted = await acceptTurn(database, owner, stack.conversation.conversationID, input, { limits: { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 2 }, holdSeconds: 60, liveTurns: () => ({ endUser: 0, assistantTurnIDs: [] }), admit: () => undefined, readsImages: true, prepare: () => ({ assembled: undefined, holdTokens: 50 }), linkRefusal: undefined });
    if (accepted.state !== "accepted") {
      throw new Error(accepted.state);
    }
    const conversation = { conversationID: stack.conversation.conversationID, conversationKey: accepted.conversationKey };
    const usage = [{ turnID: accepted.turnID, kind: "turn" as const, attempt: 0, modelID: "fake-model", inputTokens: 7, cachedInputTokens: 0, outputTokens: 1, estimated: false }];
    const settlement = { outcome: { kind: "assistantMessage" as const, text: "Once" }, usage, titleHold: 90 };
    expect(await settleTurn(database, owner, conversation, { turnID: accepted.turnID, messageID: input.messageID }, settlement)).toBe("stored");
    expect(await settleTurn(database, owner, conversation, { turnID: accepted.turnID, messageID: input.messageID }, settlement)).toBe("stored");
    expect((await ledger()).map((row) => row.input_tokens)).toEqual([7]);
    expect((await database.query("SELECT tokens FROM usage_holds WHERE turn_id = $1", [accepted.turnID])).rows).toEqual([{ tokens: 90 }]);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
  });

  it("gets no row for a stream whose metadata names no evaluated pair, and keeps a valid report a later null one would erase", async () => {
    for (const scenario of ["noMetadata", "otherModel"] as const) {
      stack.fake.set({ scenario });
      expect(await stack.conversation.sendMessage(scenario)).toMatchObject({ status: "failed" });
    }
    expect(await ledger()).toEqual([]);
    stack.fake.set({ scenario: "reply", responder: () => [...textReply("Kept"), { data: { choices: [], usage: { prompt_tokens: 30, completion_tokens: 3 } } }, { data: { choices: [], usage: null } }] });
    expect(await stack.conversation.sendMessage("Null after")).toMatchObject({ status: "completed" });
    expect((await ledger())[0]).toMatchObject({ input_tokens: 30, output_tokens: 3, estimated: false });
  });

  it("gets the row of a Turn whose browser left before its end", async () => {
    stack.fake.set({ frameDelayMs: 150 });
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "Leaving" }, createsConversation: true }), await stack.token(), {});
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.cancel();
    await waitFor(async () => (await ledger()).some((row) => row.kind === "turn"));
    expect((await ledger()).find((row) => row.kind === "turn")).toMatchObject({ input_tokens: 10, output_tokens: 2, estimated: false });
  });

  it("keeps a Turn's usage, and logs it, when its outcome cannot be stored", async () => {
    stack.fake.set({ frameDelayMs: 150 });
    const response = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "Blocked" }, createsConversation: true }), await stack.token(), {});
    const reader = response.body?.getReader();
    await reader?.read();
    const blocker = await database.connect();
    await blocker.query("BEGIN");
    await blocker.query("SELECT 1 FROM conversations WHERE conversation_id = $1 FOR UPDATE", [stack.conversation.conversationID]);
    try {
      await vi.waitFor(async () => expect((await ledger()).some((row) => row.kind === "turn")).toBe(true), { timeout: 15_000, interval: 200 });
      expect(stack.logs).toContainEqual(expect.objectContaining({ route: "turn settlement", outcome: "settlementFailed", status: 500 }));
      const holds = await database.query("SELECT 1 FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID]);
      expect(holds.rowCount).toBe(0);
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
      await reader?.cancel();
    }
  }, 30_000);

  it("numbers the call that follows a context refusal as attempt 1, the refused one using nothing", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    await waitFor(async () => (await ledger()).length === 2);
    const overflow: Refusal = { status: 400, body: `{"error":{"message":"This model's maximum context length is 16384 tokens. However, your prompt contains at least 16385 input tokens."}}` };
    let calls = 0;
    stack.fake.set({
      responder: () => {
        calls += 1;
        if (calls === 1) {
          return overflow;
        }
        return textReply("Shorter");
      },
    });
    expect(await stack.conversation.sendMessage("Second")).toMatchObject({ status: "completed", text: "Shorter" });
    expect((await ledger()).map((row) => [row.kind, row.attempt])).toEqual([
      ["turn", 0],
      ["title", 0],
      ["turn", 1],
    ]);
  });
});
