import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, createTestOrganization, operatorToken } from "../helpers/api.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });
const previousMonth = "(date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 day') AT TIME ZONE 'UTC'";
const nextMonth = "(date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month 1 day') AT TIME ZONE 'UTC'";

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

async function seed(organizationID: string, assistantID: string, modelID: string, tokens: [number, number, number], estimated = false, createdAt = "now()"): Promise<void> {
  await database.query(
    `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
     VALUES ($1, 'turn', 0, $2, $3, $4, $5, $6, $7, $8, $9, ${createdAt})`,
    [randomUUID(), organizationID, assistantID, Buffer.alloc(32, 7), modelID, tokens[0], tokens[1], tokens[2], estimated],
  );
}

function month(offset: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1)).toISOString().slice(0, 7);
}

describe("usage", () => {
  it("reads this month's Organization totals for any key, and only the Assistants a key reaches", async () => {
    const organizationID = stack.organization.organizationID;
    const first = stack.assistant.assistantID;
    const second = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere");
    await seed(organizationID, first, "fake-model", [100, 40, 10]);
    await seed(organizationID, first, "fake-model", [50, 0, 5], true);
    await seed(organizationID, second, "fake-other", [200, 0, 20]);
    await seed(organizationID, first, "fake-model", [1_000, 0, 100], false, previousMonth);
    await seed(organizationID, second, "fake-other", [5_000, 0, 500], false, nextMonth);
    await seed(elsewhere.organizationID, (await createTestAssistant(stack.service.url, elsewhere.bootstrapKey.key)).assistantID, "fake-model", [9, 0, 9]);
    const totals = { monthlyTokenLimit: 1_000_000_000, usedTokens: 385, remainingTokens: 1_000_000_000 - 385 };
    const firstTotals = { assistantID: first, inputTokens: 150, cachedInputTokens: 40, outputTokens: 15, dictatedSeconds: 0 };
    const secondTotals = { assistantID: second, inputTokens: 200, cachedInputTokens: 0, outputTokens: 20, dictatedSeconds: 0 };
    const full = await call(stack.service.url, "GET", "/v1/usage", { key: stack.key });
    expect(full).toMatchObject({ status: 200, body: { month: month(0), organization: totals } });
    expect((full.body as { assistants: unknown[] }).assistants).toEqual([firstTotals, secondTotals].sort((a, b) => a.assistantID.localeCompare(b.assistantID)));
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "first only", assistantIDs: [first] });
    expect((await call(stack.service.url, "GET", "/v1/usage", { key: restricted.key })).body).toEqual({ month: month(0), organization: totals, assistants: [firstTotals] });
    expect((await call(stack.service.url, "GET", "/v1/usage")).status).toBe(401);
  });

  it("gives the operator a monthly report by Organization, Assistant and model, with cached tokens and estimated rows", async () => {
    const organizationID = stack.organization.organizationID;
    const assistantID = stack.assistant.assistantID;
    await seed(organizationID, assistantID, "fake-model", [100, 40, 10]);
    await seed(organizationID, assistantID, "fake-model", [50, 0, 5], true);
    await seed(organizationID, assistantID, "fake-other", [7, 0, 1]);
    await seed(organizationID, assistantID, "fake-model", [1_000, 0, 100], false, previousMonth);
    const report = async (query: string) => call<{ month: string; rows: { organizationID: string }[] }>(stack.service.url, "GET", `/v1/operator/usage${query}`, { operator: operatorToken });
    const mine = (rows: { organizationID: string }[]) => rows.filter((row) => row.organizationID === organizationID);
    const current = await report("");
    expect([current.status, current.body.month, mine(current.body.rows)]).toEqual([
      200,
      month(0),
      [
        { organizationID, assistantID, modelID: "fake-model", inputTokens: 150, cachedInputTokens: 40, outputTokens: 15, dictatedSeconds: 0, records: 2, estimatedRecords: 1 },
        { organizationID, assistantID, modelID: "fake-other", inputTokens: 7, cachedInputTokens: 0, outputTokens: 1, dictatedSeconds: 0, records: 1, estimatedRecords: 0 },
      ],
    ]);
    const previous = await report(`?month=${month(-1)}`);
    expect([previous.body.month, mine(previous.body.rows)]).toEqual([month(-1), [{ organizationID, assistantID, modelID: "fake-model", inputTokens: 1_000, cachedInputTokens: 0, outputTokens: 100, dictatedSeconds: 0, records: 1, estimatedRecords: 0 }]]);
    expect(await report("?month=1999-01")).toMatchObject({ status: 200, body: { month: "1999-01", rows: [] } });
    expect((await report("?month=2026-13")).status).toBe(400);
    expect((await call(stack.service.url, "GET", "/v1/operator/usage", { key: stack.key })).status).toBe(401);
  });
});
