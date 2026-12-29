import { randomUUID } from "node:crypto";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usageWindows } from "../../src/usageLedger.js";
import { isTitleRequest } from "../helpers/fakeProxy.js";
import {
  call,
  createTestAssistant,
  createTestKey,
  operatorToken,
  testDocument,
} from "../helpers/api.js";
import { mintSessionToken } from "../helpers/sealed.js";
import {
  databaseURL,
  modelRequests,
  startStack,
  waitFor,
} from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { answering, clientTools } from "../helpers/tools.js";

let stack: Stack;
const clients: AssistantClient[] = [];
const database = new pg.Pool({ connectionString: databaseURL });
const perEndUser = {
  tokensPerEndUserPerDay: 10_000_000,
  concurrentTurnsPerEndUser: 2,
};

beforeEach(async () => {
  stack = await startStack({ stallTimeoutMs: 20_000 });
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

interface Bounds {
  dayStart: Date;
  dayEnd: Date;
  monthStart: Date;
  monthEnd: Date;
}

async function databaseBounds(): Promise<Bounds> {
  const { rows } = await database.query<{
    day_start: Date;
    day_end: Date;
    month_start: Date;
    month_end: Date;
  }>(
    `SELECT date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS day_start, (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS day_end,
            date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start, (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS month_end`,
  );
  const [row] = rows;
  if (!row) {
    throw new Error("PostgreSQL gave no bounds");
  }
  return {
    dayStart: row.day_start,
    dayEnd: row.day_end,
    monthStart: row.month_start,
    monthEnd: row.month_end,
  };
}

function documentWith(
  limits: Record<string, number>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return testDocument({ limits: { ...perEndUser, ...limits }, ...extra });
}

async function assistantWith(
  limits: Record<string, number>,
  extra: Record<string, unknown> = {},
): Promise<{
  assistantID: string;
  clientFor: (endUserID: string) => AssistantClient;
  cap: (limits: Record<string, number>) => Promise<void>;
}> {
  const { assistantID } = await createTestAssistant(
    stack.service.url,
    stack.key,
    documentWith(limits, extra),
  );
  const clientFor = (endUserID: string) => {
    const getSessionToken = () =>
      mintSessionToken({
        serviceURL: stack.service.url,
        apiKey: stack.key,
        assistantID,
        endUserID,
        promptVariables: { plan: "pro" },
      });
    const client = createAssistantClient({
      verification: "off",
      serviceURL: stack.service.url,
      assistantID,
      getSessionToken,
    });
    clients.push(client);
    return client;
  };
  const cap = async (next: Record<string, number>) => {
    const replaced = await call(
      stack.service.url,
      "PUT",
      `/v1/assistants/${assistantID}`,
      { key: stack.key, body: documentWith(next, extra) },
    );
    expect(replaced.status).toBe(200);
  };
  return { assistantID, clientFor, cap };
}

async function heldTokens(assistantID: string): Promise<number[]> {
  const { rows } = await database.query<{ tokens: number }>(
    "SELECT tokens FROM usage_holds WHERE assistant_id = $1 ORDER BY tokens",
    [assistantID],
  );
  return rows.map((row) => row.tokens);
}

async function latestHoldExpiry(assistantID: string): Promise<string> {
  const { rows } = await database.query<{ expires_at: Date }>(
    "SELECT max(expires_at) AS expires_at FROM usage_holds WHERE assistant_id = $1",
    [assistantID],
  );
  return rows[0]?.expires_at.toISOString() ?? "";
}

async function usedTokens(assistantID: string): Promise<number> {
  const { rows } = await database.query<{ used: string }>(
    "SELECT coalesce(sum(input_tokens + output_tokens), 0)::text AS used FROM usage_records WHERE assistant_id = $1",
    [assistantID],
  );
  return Number(rows[0]?.used);
}

async function recordsOf(assistantID: string): Promise<number> {
  const { rows } = await database.query(
    "SELECT 1 FROM usage_records WHERE assistant_id = $1",
    [assistantID],
  );
  return rows.length;
}

async function titled(assistantID: string, count: number): Promise<void> {
  await waitFor(
    async () =>
      (
        await database.query(
          "SELECT 1 FROM usage_records WHERE assistant_id = $1 AND kind = 'title'",
          [assistantID],
        )
      ).rows.length >= count,
  );
  await waitFor(async () => (await heldTokens(assistantID)).length === 0);
}

async function insertUsage(
  assistantID: string,
  tokens: number,
  createdAt: Date,
): Promise<void> {
  await database.query(
    `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
     VALUES ($1, 'turn', 0, $2, $3, $4, 'fake-model', $5, 0, 0, false, $6)`,
    [
      randomUUID(),
      stack.organization.organizationID,
      assistantID,
      Buffer.alloc(32, 7),
      tokens,
      createdAt,
    ],
  );
}

async function insertHold(
  assistantID: string,
  tokens: number,
  expiresInSeconds: number,
): Promise<void> {
  await database.query(
    "INSERT INTO usage_holds (turn_id, organization_id, assistant_id, end_user_hash, tokens, expires_at) VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))",
    [
      randomUUID(),
      stack.organization.organizationID,
      assistantID,
      Buffer.alloc(32, 7),
      tokens,
      expiresInSeconds,
    ],
  );
}

/*
 * Runs one slow first message on a fresh Conversation and answers the hold
 * such a Turn places, then waits for its title so nothing stays held.
 */
async function firstMessageHold(
  assistantID: string,
  clientFor: (endUserID: string) => AssistantClient,
): Promise<number> {
  stack.fake.set({ frameDelayMs: 150 });
  const sent = clientFor("probe").startConversation().sendMessage("Race");
  await waitFor(async () => (await heldTokens(assistantID)).length === 1);
  const [hold] = await heldTokens(assistantID);
  expect(await sent).toMatchObject({ status: "completed" });
  await titled(assistantID, 1);
  stack.fake.set({ frameDelayMs: 0 });
  return hold ?? 0;
}

describe("an Assistant's caps over the Assistant API", () => {
  it("are optional, read back, changed and removed, and refused out of their ranges", async () => {
    const created = await call<{
      assistantID: string;
      document: { limits: Record<string, number> };
    }>(stack.service.url, "POST", "/v1/assistants", {
      key: stack.key,
      body: documentWith({
        tokensPerDay: 50_000,
        tokensPerMonth: 1_000_000,
        concurrentTurns: 3,
      }),
    });
    expect(created.status).toBe(201);
    const path = `/v1/assistants/${created.body.assistantID}`;
    const read = async () =>
      (
        await call<{ document: { limits: Record<string, number> } }>(
          stack.service.url,
          "GET",
          path,
          { key: stack.key },
        )
      ).body.document.limits;
    expect(await read()).toMatchObject({
      tokensPerDay: 50_000,
      tokensPerMonth: 1_000_000,
      concurrentTurns: 3,
    });
    expect(
      (
        await call(stack.service.url, "PUT", path, {
          key: stack.key,
          body: documentWith({ tokensPerDay: 60_000 }),
        })
      ).status,
    ).toBe(200);
    expect(await read()).toMatchObject({ tokensPerDay: 60_000 });
    expect(Object.keys(await read())).not.toContain("tokensPerMonth");
    expect(
      (
        await call(stack.service.url, "PUT", path, {
          key: stack.key,
          body: documentWith({}),
        })
      ).status,
    ).toBe(200);
    expect(
      Object.keys(await read()).filter((name) =>
        ["tokensPerDay", "tokensPerMonth", "concurrentTurns"].includes(name),
      ),
    ).toEqual([]);
    const refused = await call<{ issues: { path: string }[] }>(
      stack.service.url,
      "PUT",
      path,
      {
        key: stack.key,
        body: documentWith({
          tokensPerDay: 0,
          tokensPerMonth: 1_000_000_000_001,
          concurrentTurns: 10_001,
        }),
      },
    );
    expect([
      refused.status,
      refused.body.issues.map((issue) => issue.path).sort(),
    ]).toEqual([
      400,
      [
        "limits.concurrentTurns",
        "limits.tokensPerDay",
        "limits.tokensPerMonth",
      ],
    ]);
  });
});

describe("an Assistant's daily and monthly tokens", () => {
  it("refuse a Turn whose hold cannot fit even an empty window as exceeding the Assistant's budget, with no retry, storing and charging nothing", async () => {
    const daily = await assistantWith({ tokensPerDay: 1_000 });
    const conversation = daily.clientFor("oversized").startConversation();
    expect(await conversation.sendMessage("Too big")).toEqual({
      status: "failed",
      reason: "refused",
      endedBy: "service",
      httpStatus: 409,
      code: "turnExceedsAssistantBudget",
    });
    expect([
      await recordsOf(daily.assistantID),
      await heldTokens(daily.assistantID),
      (await conversation.read().catch((error: unknown) => error)) instanceof
        Error,
    ]).toEqual([0, [], true]);
    const monthly = await assistantWith({ tokensPerMonth: 1_000 });
    expect(
      await monthly
        .clientFor("oversized")
        .startConversation()
        .sendMessage("Too big"),
    ).toEqual({
      status: "failed",
      reason: "refused",
      endedBy: "service",
      httpStatus: 409,
      code: "turnExceedsAssistantBudget",
    });
    expect(modelRequests(stack.fake)).toHaveLength(0);
  });

  it("admit one of two End Users racing for the last hold, and refuse the other", async () => {
    const { assistantID, clientFor, cap } = await assistantWith({
      tokensPerDay: 1_000_000,
    });
    const hold = await firstMessageHold(assistantID, clientFor);
    await cap({
      tokensPerDay:
        (await usedTokens(assistantID)) + hold + Math.floor(hold / 2),
    });
    stack.fake.set({ frameDelayMs: 100 });
    const outcomes = await Promise.all(
      ["racer-a", "racer-b"].map((endUserID) =>
        clientFor(endUserID).startConversation().sendMessage("Race"),
      ),
    );
    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual([
      "completed",
      "limit",
    ]);
    expect(
      outcomes.find((outcome) => outcome.status === "limit"),
    ).toMatchObject({ scope: "assistantDay" });
  });

  it("free a running Turn's hold for another End User once it is cancelled and settled", async () => {
    const { assistantID, clientFor, cap } = await assistantWith({
      tokensPerDay: 1_000_000,
    });
    const hold = await firstMessageHold(assistantID, clientFor);
    await cap({
      tokensPerDay:
        (await usedTokens(assistantID)) + hold + Math.floor(hold / 2),
    });
    stack.fake.set({ scenario: "stall", deltas: ["Partial "] });
    const running = clientFor("first").startConversation();
    const sent = running.sendMessage("Long");
    await waitFor(async () => (await heldTokens(assistantID)).length === 1);
    const waiting = clientFor("second").startConversation();
    expect(await waiting.sendMessage("Meanwhile")).toMatchObject({
      status: "limit",
      scope: "assistantDay",
    });
    expect(await running.stop()).toBe("cancelled");
    await sent;
    await waitFor(async () => (await heldTokens(assistantID)).length === 0);
    stack.fake.set({ scenario: "reply", deltas: ["Done"] });
    expect(await waiting.sendMessage("After")).toMatchObject({
      status: "completed",
    });
  });

  it("drop an expired hold, and retry behind a live hold that no Turn here runs, as left by a restart, when it expires", async () => {
    const { assistantID, clientFor } = await assistantWith({
      tokensPerDay: 100_000,
    });
    await insertHold(assistantID, 100_000, -1);
    expect(
      await clientFor("after-expiry").startConversation().sendMessage("Hello"),
    ).toMatchObject({ status: "completed" });
    await titled(assistantID, 1);
    await insertHold(assistantID, 99_000, 90);
    expect(
      await clientFor("behind-a-live-hold")
        .startConversation()
        .sendMessage("Hello"),
    ).toEqual({
      status: "limit",
      scope: "assistantDay",
      retryAt: await latestHoldExpiry(assistantID),
    });
  });

  it("skip the title, keeping the provisional one, when the caps leave no room for its hold once the Turn settles", async () => {
    const bounds = await databaseBounds();
    const { assistantID, clientFor } = await assistantWith({
      tokensPerDay: 1_000_000,
    });
    stack.fake.set({ frameDelayMs: 150 });
    const conversation = clientFor("untitled").startConversation();
    const sent = conversation.sendMessage("Name this Conversation");
    await waitFor(async () => (await heldTokens(assistantID)).length === 1);
    await insertUsage(assistantID, 999_990, bounds.dayStart);
    expect(await sent).toMatchObject({ status: "completed" });
    for (let check = 0; check < 10; check += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await conversation.read()).title).toBe("Name this Conversation");
    }
    expect([
      stack.fake.requests.some((request) => isTitleRequest(request.body)),
      await heldTokens(assistantID),
    ]).toEqual([false, []]);
  });

  it("store Client Tool results that meet a cap without calling the model", async () => {
    const bounds = await databaseBounds();
    const { assistantID, clientFor } = await assistantWith(
      { tokensPerDay: 1_000_000 },
      { clientTools },
    );
    stack.fake.set({
      responder: answering([
        { callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] },
      ]),
    });
    const client = clientFor("tools");
    client.registerTool("getBalance", async () => {
      await insertUsage(assistantID, 999_000, bounds.dayStart);
      return 42;
    });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Balance?")).toEqual({
      status: "limit",
      scope: "assistantDay",
      retryAt: bounds.dayEnd.toISOString(),
    });
    expect(
      (await conversation.read()).entries.map((entry) => entry.kind),
    ).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    expect(modelRequests(stack.fake)).toHaveLength(1);
    expect(await heldTokens(assistantID)).toEqual([]);
  });

  it("store Client Tool results that a Turn larger than a cap answers, without calling the model", async () => {
    const { assistantID, clientFor, cap } = await assistantWith(
      { tokensPerDay: 1_000_000 },
      { clientTools },
    );
    stack.fake.set({
      responder: answering([
        { callID: "c1", name: "getBalance", parts: ['{"currency":"EUR"}'] },
      ]),
    });
    const client = clientFor("tools");
    client.registerTool("getBalance", async () => {
      await cap({ tokensPerDay: 1 });
      return 42;
    });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Balance?")).toMatchObject({
      status: "failed",
      reason: "refused",
      endedBy: "service",
      httpStatus: 409,
      code: "turnExceedsAssistantBudget",
    });
    expect(
      (await conversation.read()).entries.map((entry) => entry.kind),
    ).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    expect(modelRequests(stack.fake)).toHaveLength(1);
    expect(await heldTokens(assistantID)).toEqual([]);
  });

  it("leave another Assistant the Organization's remaining tokens", async () => {
    const capped = await assistantWith({ tokensPerMonth: 1_000_000 });
    await insertUsage(capped.assistantID, 1_000_000, (await databaseBounds()).dayStart);
    const open = await assistantWith({});
    expect(
      await capped.clientFor("shared").startConversation().sendMessage("Hello"),
    ).toMatchObject({ status: "limit", scope: "assistantMonth" });
    expect(
      await open.clientFor("shared").startConversation().sendMessage("Hello"),
    ).toMatchObject({ status: "completed" });
  });

  it("count the tokens of the database's UTC day and month, from their first instant to before their end, and every live hold, read with the holds in one statement", async () => {
    const { assistantID } = await assistantWith({ tokensPerDay: 1_000_000 });
    const bounds = await databaseBounds();
    const scope = {
      organizationID: stack.organization.organizationID,
      assistantID,
      endUserHash: Buffer.alloc(32, 9),
      endUserKey: Buffer.alloc(32),
      browserKeyDigest: null,
      holderHash: Buffer.alloc(32, 9),
      usageGroupHash: null,
    };
    const placed: [number, Date][] = [
      [1, new Date(bounds.monthStart.getTime() - 1)],
      [10, bounds.monthStart],
      [100, new Date(bounds.dayStart.getTime() - 1)],
      [1_000, bounds.dayStart],
      [10_000, new Date(bounds.dayEnd.getTime() - 1)],
      [100_000, bounds.dayEnd],
      [1_000_000, bounds.monthEnd],
    ];
    for (const [tokens, at] of placed) {
      await insertUsage(assistantID, tokens, at);
    }
    await insertHold(assistantID, 10_000_000, 60);
    const within = (start: Date, end: Date) => placed.filter(([, at]) => at >= start && at < end).reduce((sum, [tokens]) => sum + tokens, 10_000_000);
    const query = vi.spyOn(database, "query");
    const windows = await usageWindows(database, scope, true);
    expect(query).toHaveBeenCalledTimes(1);
    query.mockRestore();
    expect(windows.assistantHolds).toEqual([{ turnID: expect.any(String), tokens: 10_000_000, expiresAt: expect.stringMatching(/Z$/) }]);
    expect([windows.assistantDayUsed, windows.assistantMonthUsed, windows.dayEnd, windows.monthEnd]).toEqual([
      within(bounds.dayStart, bounds.dayEnd),
      within(bounds.monthStart, bounds.monthEnd),
      bounds.dayEnd.toISOString(),
      bounds.monthEnd.toISOString(),
    ]);
    expect(await usageWindows(database, scope, false)).toMatchObject({
      assistantDayUsed: 0,
      assistantMonthUsed: 0,
    });
  });
});

describe("an Assistant's concurrent Turns", () => {
  it("refuse another End User's Turn while the Assistant runs its cap, with a short retry, and let it through after", async () => {
    const { assistantID, clientFor } = await assistantWith({
      concurrentTurns: 1,
    });
    stack.fake.set({ frameDelayMs: 150 });
    const first = clientFor("first").startConversation().sendMessage("Slow");
    await waitFor(async () => (await heldTokens(assistantID)).length === 1);
    const other = clientFor("second").startConversation();
    const refused = await other.sendMessage("Meanwhile");
    expect(refused).toMatchObject({
      status: "limit",
      scope: "assistantConcurrentTurns",
    });
    const retryAt = Date.parse((refused as { retryAt: string }).retryAt);
    expect(retryAt - Date.now()).toBeGreaterThan(0);
    expect(retryAt - Date.now()).toBeLessThanOrEqual(5_000);
    expect(await first).toMatchObject({ status: "completed" });
    stack.fake.set({ frameDelayMs: 0 });
    expect(await other.sendMessage("Released")).toMatchObject({
      status: "completed",
    });
  });
});

interface Usage {
  organization: { remainingTokens: number };
  assistantBudgets: {
    assistantID: string;
    day: Record<string, unknown> | null;
    month: Record<string, unknown> | null;
    concurrentTurns: Record<string, unknown> | null;
    organizationBindsFirst: boolean;
  }[];
  unavailableAssistantBudgets: string[];
}

function damagedUsageReads(): number {
  return stack.logs.filter(
    (record) =>
      "route" in record &&
      record.route === "/v1/usage" &&
      record.outcome === "storedDataIntegrity",
  ).length;
}

describe("the current usage", () => {
  it("still answers when an Assistant's document fails its integrity check, naming that Assistant and logging it", async () => {
    const readable = await assistantWith({ tokensPerDay: 5_000 });
    const damaged = await assistantWith({ tokensPerDay: 5_000 });
    await database.query(
      "UPDATE assistants SET document = decode('00', 'hex') WHERE assistant_id = $1",
      [damaged.assistantID],
    );
    const usage = await call<Usage>(
      stack.service.url,
      "GET",
      "/v1/usage",
      { key: stack.key },
    );
    expect([
      usage.status,
      usage.body.assistantBudgets.map((budget) => budget.assistantID),
      usage.body.unavailableAssistantBudgets,
    ]).toEqual([200, [readable.assistantID], [damaged.assistantID]]);
    expect(damagedUsageReads()).toBe(1);
    const scoped = await createTestKey(stack.service.url, stack.key, { name: "readable only", assistantIDs: [readable.assistantID] });
    const inScope = await call<Usage>(stack.service.url, "GET", "/v1/usage", { key: scoped.key });
    expect([inScope.status, inScope.body.unavailableAssistantBudgets]).toEqual([200, []]);
    expect(damagedUsageReads()).toBe(1);
  });

  it("shows each capped Assistant's budgets and whether the Organization's remaining tokens bind first", async () => {
    const bounds = await databaseBounds();
    const capped = await assistantWith({
      tokensPerDay: 5_000,
      tokensPerMonth: 20_000,
      concurrentTurns: 4,
    });
    const concurrencyOnly = await assistantWith({ concurrentTurns: 2 });
    await assistantWith({});
    await insertUsage(capped.assistantID, 1_000, bounds.dayStart);
    await insertHold(capped.assistantID, 500, 60);
    const usage = async () =>
      (
        await call<Usage>(stack.service.url, "GET", "/v1/usage", {
          key: stack.key,
        })
      ).body;
    const first = await usage();
    expect(first.assistantBudgets).toEqual([
      {
        assistantID: capped.assistantID,
        day: {
          limit: 5_000,
          usedTokens: 1_000,
          heldTokens: 500,
          remainingTokens: 3_500,
          resetsAt: bounds.dayEnd.toISOString(),
        },
        month: {
          limit: 20_000,
          usedTokens: 1_000,
          heldTokens: 500,
          remainingTokens: 18_500,
          resetsAt: bounds.monthEnd.toISOString(),
        },
        concurrentTurns: { limit: 4, running: 0 },
        organizationBindsFirst: false,
      },
      {
        assistantID: concurrencyOnly.assistantID,
        day: null,
        month: null,
        concurrentTurns: { limit: 2, running: 0 },
        organizationBindsFirst: false,
      },
    ]);
    const limited = await call(
      stack.service.url,
      "PUT",
      `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`,
      { operator: operatorToken, body: { monthlyTokenLimit: 4_000 } },
    );
    expect(limited.status).toBe(200);
    const second = await usage();
    expect([
      second.organization.remainingTokens,
      second.assistantBudgets[0]?.organizationBindsFirst,
    ]).toEqual([2_500, true]);
  });
});
