import { randomUUID } from "node:crypto";
import { turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as turnUndo from "../../src/turnUndo.js";
import { databaseURL, postTurn, rawFrames, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const undo = vi.hoisted(() => ({ mode: "pass" as "pass" | "losing" | "lostReply" | "deletedMeanwhile", attempts: 0, conversationID: "" }));

vi.mock("../../src/turnUndo.js", async (importOriginal) => {
  const actual = await importOriginal<typeof turnUndo>();
  return {
    ...actual,
    undoTurn: async (...args: Parameters<typeof actual.undoTurn>) => {
      undo.attempts += 1;
      if (undo.mode === "pass" || (undo.mode !== "losing" && undo.attempts > 1)) {
        return actual.undoTurn(...args);
      }
      if (undo.mode === "deletedMeanwhile") {
        await database.query("DELETE FROM conversations WHERE conversation_id = $1", [undo.conversationID]);
        throw new Error("Connection terminated");
      }
      if (undo.attempts === 1) {
        await actual.undoTurn(...args);
      }
      throw new Error("Connection terminated");
    },
  };
});

const database = vi.hoisted(() => ({ query: (_sql: string, _values: unknown[]): Promise<unknown> => Promise.reject(new Error("not ready")) }));
const pool = new pg.Pool({ connectionString: databaseURL, max: 2 });
database.query = (sql, values) => pool.query(sql, values);
let stack: Stack;

beforeEach(async () => {
  undo.mode = "pass";
  undo.attempts = 0;
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await pool.end();
});

function refuse(): void {
  stack.fake.set({ responder: () => ({ status: 402, body: JSON.stringify({ error: { type: "insufficient_quota", code: "quota_exhausted", resetsAt: new Date(Date.now() + 30 * 86_400_000).toISOString() } }) }) });
}

async function holds(): Promise<number> {
  return (await pool.query("SELECT 1 FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID])).rowCount ?? 0;
}

describe("a billing limit whose undo commits but whose reply is lost", () => {
  it("stores no failure on the Conversation, ends the stream without an outcome, and frees the next message", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    refuse();
    undo.mode = "losing";
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" } }), await stack.token())).text());
    expect(frames).toEqual([]);
    expect(undo.attempts).toBeGreaterThan(1);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(stack.logs).toContainEqual(expect.objectContaining({ route: "turn settlement", outcome: "settlementFailed", status: 500 }));
    expect(await holds()).toBe(0);
    undo.mode = "pass";
    stack.fake.set({ responder: () => undefined });
    expect(await stack.conversation.sendMessage("Again")).toMatchObject({ status: "completed" });
  });

  it("does not answer conversationDeleted for the Conversation the undo removed", async () => {
    refuse();
    undo.mode = "losing";
    const conversationID = randomUUID();
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" }, createsConversation: true }), await stack.token())).text());
    expect(frames).toEqual([]);
    expect((await pool.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [conversationID])).rowCount).toBe(0);
  });

  it("ends as a limit when a retry finds gone the new Conversation its own lost attempt removed", async () => {
    refuse();
    undo.mode = "lostReply";
    const path = turnPath(stack.assistant.assistantID, randomUUID());
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" }, createsConversation: true }), await stack.token())).text());
    expect(frames.map((frame) => frame.event)).toEqual([{ seq: 1, kind: "turn.limit", scope: "organizationMonth", retryAt: expect.any(String) }]);
    expect(undo.attempts).toBe(2);
    expect(await holds()).toBe(0);
  });

  it("ends as conversationDeleted when a retry finds gone the new Conversation a deletion removed after a failed attempt", async () => {
    refuse();
    undo.mode = "deletedMeanwhile";
    undo.conversationID = randomUUID();
    const path = turnPath(stack.assistant.assistantID, undo.conversationID);
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" }, createsConversation: true }), await stack.token())).text());
    expect(frames.map((frame) => frame.event)).toEqual([
      { seq: 1, kind: "turn.started", turnID: expect.any(String) },
      { seq: 2, kind: "turn.failed", failure: { reason: "conversationDeleted" } },
    ]);
    expect(undo.attempts).toBe(2);
    expect(await holds()).toBe(0);
  });
});
