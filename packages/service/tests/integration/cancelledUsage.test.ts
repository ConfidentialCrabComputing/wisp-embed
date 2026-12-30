import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { estimatedTokens } from "../../src/contextWindow.js";
import { call, createTestAssistant, publicDocument } from "../helpers/api.js";
import { databaseURL, modelRequests, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
let database: pg.Pool;
let client: AssistantClient | undefined;

beforeAll(() => {
  database = new pg.Pool({ connectionString: databaseURL, max: 4 });
});

afterAll(async () => {
  await database.end();
});

afterEach(async () => {
  client?.close();
  client = undefined;
  await stack.close();
});

interface Recorded {
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

async function recorded(assistantID: string): Promise<Recorded[]> {
  const { rows } = await database.query<Recorded>(
    "SELECT input_tokens AS \"inputTokens\", output_tokens AS \"outputTokens\", estimated FROM usage_records WHERE assistant_id = $1 AND kind = 'turn' ORDER BY created_at",
    [assistantID],
  );
  return rows;
}

async function heldTokens(assistantID: string): Promise<number> {
  const { rows } = await database.query<{ tokens: number }>("SELECT tokens FROM usage_holds WHERE assistant_id = $1", [assistantID]);
  return rows[0]?.tokens ?? 0;
}

async function withKnowledgeStalled<T>(assistantID: string, run: () => Promise<T>): Promise<T> {
  await database.query("UPDATE assistants SET knowledge_revision = knowledge_revision + 1 WHERE assistant_id = $1", [assistantID]);
  const lock = await database.connect();
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE knowledge_files IN ACCESS EXCLUSIVE MODE");
    return await run();
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
}

async function sendAndStop(conversation: Conversation, assistantID: string, ready: () => Promise<boolean>): Promise<{ outcome: unknown; held: number }> {
  let started = false;
  const sent = conversation.sendMessage("Hi", {
    onEvent: (event) => {
      started = started || event.kind === "turn.started";
    },
  });
  let settled = false;
  void sent.finally(() => {
    settled = true;
  });
  await waitFor(async () => settled || (started && (await ready())));
  if (settled) {
    return { outcome: await sent, held: 0 };
  }
  const held = await heldTokens(assistantID);
  await conversation.stop();
  return { outcome: await sent, held };
}

const waitsForStop = { stallTimeoutMs: 15_000 };
const requestLeft = (calls: number) => async () => modelRequests(stack.fake).length > calls;
const stillPreparing = async () => true;

async function publicClient(): Promise<{ assistantID: string; open: () => Conversation }> {
  const assistant = await createTestAssistant(stack.service.url, stack.key, publicDocument());
  const opened = createAssistantClient({ serviceURL: stack.service.url, assistantID: assistant.assistantID, verification: "off" });
  client = opened;
  return { assistantID: assistant.assistantID, open: () => opened.startConversation() };
}

async function capTokensPerDay(assistantID: string, tokensPerDay: number): Promise<void> {
  const limits = { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay, tokensPerMonth: 500_000_000, concurrentTurns: 20, imagesPerMessage: 0, documentsPerMessage: 0 };
  const replaced = await call(stack.service.url, "PUT", `/v1/assistants/${assistantID}`, { key: stack.key, body: publicDocument({ limits }) });
  expect(replaced.status).toBe(200);
}

/*
 * Cancels one Turn to learn its hold and its recorded estimate, caps the
 * Assistant's daily tokens just above one more such Turn, then sends and
 * cancels until a send is refused: without the estimate, nothing is ever
 * counted and every send gets in.
 */
async function cancelsUntilLimited(assistantID: string, open: () => Conversation, stop: (conversation: Conversation) => Promise<{ outcome: unknown; held: number }>): Promise<unknown[]> {
  const first = await stop(open());
  expect(first.outcome).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
  const [estimate] = await recorded(assistantID);
  expect(estimate).toEqual({ inputTokens: expect.any(Number), outputTokens: 0, estimated: true });
  const inputTokens = estimate?.inputTokens ?? 0;
  expect(inputTokens).toBeGreaterThan(0);
  await capTokensPerDay(assistantID, first.held + inputTokens + Math.floor(inputTokens / 2));
  const outcomes: unknown[] = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { outcome } = await stop(open());
    outcomes.push(outcome);
    if (typeof outcome === "object" && outcome !== null && "status" in outcome && outcome.status === "limit") {
      break;
    }
  }
  return outcomes;
}

describe("a Turn of an Assistant without a backend, cancelled before the proxy's metadata", () => {
  it("after its model request left counts an estimate, so repeated sends and Stops end in turn.limit", { timeout: 60_000 }, async () => {
    stack = await startStack(waitsForStop);
    stack.fake.set({ scenario: "stall", deltas: [], frameDelayMs: 20_000 });
    const { assistantID, open } = await publicClient();
    const outcomes = await cancelsUntilLimited(assistantID, open, (conversation) => sendAndStop(conversation, assistantID, requestLeft(modelRequests(stack.fake).length)));
    expect(outcomes).toEqual([{ status: "failed", reason: "cancelled", endedBy: "endUser" }, { status: "limit", scope: "assistantDay", retryAt: expect.any(String) }]);
  });

  it("before its model request left counts an estimate too, so repeated sends and Stops end in turn.limit", { timeout: 60_000 }, async () => {
    stack = await startStack();
    const { assistantID, open } = await publicClient();
    const outcomes = await withKnowledgeStalled(assistantID, () => cancelsUntilLimited(assistantID, open, (conversation) => sendAndStop(conversation, assistantID, stillPreparing)));
    expect(outcomes).toEqual([{ status: "failed", reason: "cancelled", endedBy: "endUser" }, { status: "limit", scope: "assistantDay", retryAt: expect.any(String) }]);
    expect(modelRequests(stack.fake)).toEqual([]);
  });
});

describe("a Turn of an Assistant with a backend, cancelled before the proxy's metadata", () => {
  it("records nothing when its model request never left", { timeout: 60_000 }, async () => {
    stack = await startStack();
    const { assistantID } = stack.assistant;
    const { outcome } = await withKnowledgeStalled(assistantID, () => sendAndStop(stack.conversation, assistantID, stillPreparing));
    expect([outcome, modelRequests(stack.fake), await recorded(assistantID)]).toEqual([{ status: "failed", reason: "cancelled", endedBy: "endUser" }, [], []]);
  });

  it("records an estimate once its model request left", { timeout: 60_000 }, async () => {
    stack = await startStack(waitsForStop);
    stack.fake.set({ scenario: "stall", deltas: [], frameDelayMs: 20_000 });
    const { assistantID } = stack.assistant;
    const { outcome } = await sendAndStop(stack.conversation, assistantID, requestLeft(0));
    expect([outcome, await recorded(assistantID)]).toEqual([{ status: "failed", reason: "cancelled", endedBy: "endUser" }, [{ inputTokens: expect.any(Number), outputTokens: 0, estimated: true }]]);
  });
});

describe("a Turn stopped while the model reasons, before the provider reports usage", () => {
  const thought = "x".repeat(900);
  const quiet = { data: { choices: [{ index: 0, delta: {}, finish_reason: null }] } };
  const reasoningThenQuiet = (delta: Record<string, string>) => () => [{ data: { choices: [{ index: 0, delta, finish_reason: null }] } }, ...Array.from({ length: 400 }, () => quiet)];

  async function stopAfterReasoning(delta: Record<string, string>): Promise<Recorded[]> {
    stack.fake.set({ frameDelayMs: 50, responder: reasoningThenQuiet(delta) });
    const calls = modelRequests(stack.fake).length;
    const { outcome } = await sendAndStop(stack.conversation, stack.assistant.assistantID, async () => {
      if (modelRequests(stack.fake).length === calls) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return true;
    });
    expect(outcome).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    return recorded(stack.assistant.assistantID);
  }

  it("counts the reasoning as output, and a delta that carries it under both names once", { timeout: 60_000 }, async () => {
    stack = await startStack();
    const [once] = await stopAfterReasoning({ reasoning_content: thought });
    expect(once).toEqual({ inputTokens: expect.any(Number), outputTokens: expect.any(Number), estimated: true });
    expect(once?.outputTokens).toBe(estimatedTokens(thought.length));
    const rows = await stopAfterReasoning({ reasoning_content: thought, reasoning: thought });
    expect(rows).toHaveLength(2);
    expect(rows[1]?.outputTokens).toBe(once?.outputTokens);
    const long = "x".repeat(60_000);
    const capped = await stopAfterReasoning({ reasoning_content: long });
    const budget = Number((JSON.parse(modelRequests(stack.fake).at(-1)?.body ?? "{}") as { max_tokens?: number }).max_tokens);
    expect(estimatedTokens(long.length)).toBeGreaterThan(budget);
    expect(capped[2]?.outputTokens).toBe(budget);
  });
});
