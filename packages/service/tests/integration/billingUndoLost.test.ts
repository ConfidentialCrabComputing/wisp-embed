import { randomUUID } from "node:crypto";
import { turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as turnUndo from "../../src/turnUndo.js";
import { databaseURL, postTurn, rawFrames, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const undo = vi.hoisted(() => ({ losing: false, attempts: 0 }));

vi.mock("../../src/turnUndo.js", async (importOriginal) => {
  const actual = await importOriginal<typeof turnUndo>();
  return {
    ...actual,
    undoTurn: async (...args: Parameters<typeof actual.undoTurn>) => {
      undo.attempts += 1;
      if (!undo.losing) {
        return actual.undoTurn(...args);
      }
      if (undo.attempts === 1) {
        await actual.undoTurn(...args);
      }
      throw new Error("Connection terminated");
    },
  };
});

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;

beforeEach(async () => {
  undo.losing = false;
  undo.attempts = 0;
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function refuse(): void {
  stack.fake.set({ responder: () => ({ status: 402, body: JSON.stringify({ error: { type: "insufficient_quota", code: "quota_exhausted", resetsAt: new Date(Date.now() + 30 * 86_400_000).toISOString() } }) }) });
}

async function holds(): Promise<number> {
  return (await database.query("SELECT 1 FROM usage_holds WHERE organization_id = $1", [stack.organization.organizationID])).rowCount ?? 0;
}

describe("a billing limit whose undo commits but whose reply is lost", () => {
  it("stores no failure on the Conversation, ends the stream without an outcome, and frees the next message", async () => {
    expect(await stack.conversation.sendMessage("First")).toMatchObject({ status: "completed" });
    refuse();
    undo.losing = true;
    const path = turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" } }), await stack.token())).text());
    expect(frames).toEqual([]);
    expect(undo.attempts).toBeGreaterThan(1);
    expect((await stack.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage"]);
    expect(stack.logs).toContainEqual(expect.objectContaining({ route: "turn settlement", outcome: "settlementFailed", status: 500 }));
    expect(await holds()).toBe(0);
    undo.losing = false;
    stack.fake.set({ responder: () => undefined });
    expect(await stack.conversation.sendMessage("Again")).toMatchObject({ status: "completed" });
  });

  it("does not answer conversationDeleted for the Conversation the undo removed", async () => {
    refuse();
    undo.losing = true;
    const conversationID = randomUUID();
    const path = turnPath(stack.assistant.assistantID, conversationID);
    const frames = rawFrames(await (await postTurn(stack.service.url, path, JSON.stringify({ message: { text: "Refused" }, createsConversation: true }), await stack.token())).text());
    expect(frames).toEqual([]);
    expect((await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [conversationID])).rowCount).toBe(0);
  });
});
