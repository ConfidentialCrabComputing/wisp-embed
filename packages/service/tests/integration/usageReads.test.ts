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
    await seed(elsewhere.organizationID, (await createTestAssistant(stack.service.url, elsewhere.apiKey.key)).assistantID, "fake-model", [9, 0, 9]);
    const totals = { monthlyTokenLimit: 1_000_000_000, usedTokens: 385, remainingTokens: 1_000_000_000 - 385 };
    const firstTotals = { assistantID: first, inputTokens: 150, cachedInputTokens: 40, outputTokens: 15, dictatedSeconds: 0 };
    const secondTotals = { assistantID: second, inputTokens: 200, cachedInputTokens: 0, outputTokens: 20, dictatedSeconds: 0 };
    const full = await call(stack.service.url, "GET", "/v1/usage", { key: stack.key });
    expect(full).toMatchObject({ status: 200, body: { month: month(0), organization: totals } });
    expect((full.body as { assistants: unknown[] }).assistants).toEqual([firstTotals, secondTotals].sort((a, b) => a.assistantID.localeCompare(b.assistantID)));
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "first only", assistantIDs: [first] });
    expect((await call(stack.service.url, "GET", "/v1/usage", { key: restricted.key })).body).toEqual({ month: month(0), organization: totals, assistants: [firstTotals], assistantBudgets: [], unavailableAssistantBudgets: [] });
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

  it("reports usage per day, Assistant and model over a UTC period, each row priced at its own model's price", async () => {
    const organizationID = stack.organization.organizationID;
    const first = stack.assistant.assistantID;
    const second = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere");
    const at = (instant: string) => `'${instant}'::timestamptz`;
    const million: [number, number, number] = [1_000_000, 400_000, 100_000];
    await seed(organizationID, first, "fake-model", million, false, at("2026-03-02T10:15:00Z"));
    await seed(organizationID, first, "fake-other", million, true, at("2026-03-03T23:59:59Z"));
    await seed(organizationID, first, "retired-model", [10, 0, 1], false, at("2026-03-03T08:00:00Z"));
    await seed(organizationID, second, "fake-other", [100_000, 0, 10_000], false, at("2026-03-02T00:00:00Z"));
    await seed(organizationID, first, "fake-model", [7, 0, 7], false, at("2026-03-01T23:59:59Z"));
    await seed(organizationID, first, "fake-model", [7, 0, 7], false, at("2026-03-04T00:00:00Z"));
    await seed(elsewhere.organizationID, (await createTestAssistant(stack.service.url, elsewhere.apiKey.key)).assistantID, "fake-model", [9, 0, 9], false, at("2026-03-02T12:00:00Z"));
    await database.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, seconds, created_at)
       VALUES ($1, 'dictation', 0, $2, $3, $4, 'fake-transcriber', 0, 0, 0, false, 12.5, '2026-03-02T11:00:00Z')`,
      [randomUUID(), organizationID, first, Buffer.alloc(32, 7)],
    );
    const row = (bucket: string, assistantID: string, modelID: string, tokens: [number, number, number], extra: { dictatedSeconds?: number; estimatedRecords?: number; unpricedRecords?: number; costUSD: number }) => ({
      bucket,
      assistantID,
      modelID,
      inputTokens: tokens[0],
      cachedInputTokens: tokens[1],
      outputTokens: tokens[2],
      dictatedSeconds: extra.dictatedSeconds ?? 0,
      records: 1,
      estimatedRecords: extra.estimatedRecords ?? 0,
      unpricedRecords: extra.unpricedRecords ?? 0,
      costUSD: expect.closeTo(extra.costUSD, 10),
    });
    const ordered = <T extends { bucket: string; assistantID: string; modelID: string }>(rows: T[]) =>
      [...rows].sort((a, b) => a.bucket.localeCompare(b.bucket) || a.assistantID.localeCompare(b.assistantID) || a.modelID.localeCompare(b.modelID));
    const firstRows = [
      row("2026-03-02", first, "fake-model", million, { costUSD: 0.2 + 0.1 * 2 }),
      row("2026-03-02", first, "fake-transcriber", [0, 0, 0], { dictatedSeconds: 12.5, costUSD: 0 }),
      row("2026-03-03", first, "fake-other", million, { estimatedRecords: 1, costUSD: 0.6 * 0.5 + 0.4 * 0.25 + 0.1 * 3 }),
      row("2026-03-03", first, "retired-model", [10, 0, 1], { unpricedRecords: 1, costUSD: 0 }),
    ];
    const secondRow = row("2026-03-02", second, "fake-other", [100_000, 0, 10_000], { costUSD: 0.1 * 0.5 + 0.01 * 3 });
    const organization = {
      inputTokens: 2_100_010,
      cachedInputTokens: 800_000,
      outputTokens: 210_001,
      dictatedSeconds: 12.5,
      records: 5,
      estimatedRecords: 1,
      unpricedRecords: 1,
      costUSD: expect.closeTo(0.4 + 0.7 + 0.08, 10),
    };
    const report = (query: string, key: string | undefined = stack.key) => call(stack.service.url, "GET", `/v1/usage/report${query}`, { key });
    const full = await report("?from=2026-03-02&to=2026-03-03");
    expect([full.status, full.body]).toEqual([200, { from: "2026-03-02", to: "2026-03-03", granularity: "day", organization, rows: ordered([...firstRows, secondRow]) }]);
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "first only", assistantIDs: [first] });
    expect((await report("?from=2026-03-02&to=2026-03-03", restricted.key)).body).toEqual({ from: "2026-03-02", to: "2026-03-03", granularity: "day", organization, rows: ordered(firstRows) });
    const buckets = async (granularity: string) => ((await report(`?from=2026-03-02&to=2026-03-03&granularity=${granularity}`)).body as { rows: { bucket: string }[] }).rows.map((entry) => entry.bucket);
    expect(new Set(await buckets("week"))).toEqual(new Set(["2026-03-02"]));
    const sunday = ((await report("?from=2026-03-01&to=2026-03-02&granularity=week")).body as { rows: { bucket: string; inputTokens: number }[] }).rows;
    expect(sunday.filter((entry) => entry.bucket === "2026-02-23").map((entry) => entry.inputTokens)).toEqual([7]);
    expect(new Set(await buckets("month"))).toEqual(new Set(["2026-03-01"]));
    expect(new Set(await buckets("hour"))).toEqual(new Set(["2026-03-02T00:00:00Z", "2026-03-02T10:00:00Z", "2026-03-02T11:00:00Z", "2026-03-03T08:00:00Z", "2026-03-03T23:00:00Z"]));
    const serialized = JSON.stringify(full.body);
    expect([Buffer.alloc(32, 7).toString("hex"), Buffer.alloc(32, 7).toString("base64"), "endUser", "end_user"].filter((secret) => serialized.includes(secret))).toEqual([]);
    expect((await report("?from=2026-03-02&to=2026-03-02&granularity=hour")).body).toMatchObject({ organization: { costUSD: expect.closeTo(0.4 + 0.08, 10) } });
    expect((await report("?from=2025-03-02&to=2025-03-03")).body).toEqual({ from: "2025-03-02", to: "2025-03-03", granularity: "day", organization: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, dictatedSeconds: 0, records: 0, estimatedRecords: 0, unpricedRecords: 0, costUSD: 0 }, rows: [] });
  });

  it("refuses an invalid or too long period with the field that is wrong, and a request without a credential", async () => {
    const refused = async (query: string) => {
      const answer = await call<{ error: string; issues: { path: string }[] }>(stack.service.url, "GET", `/v1/usage/report${query}`, { key: stack.key });
      return [answer.status, answer.body.error, answer.body.issues.map((issue) => issue.path)];
    };
    expect(await refused("?to=2026-03-03")).toEqual([400, "invalidRequest", ["from"]]);
    expect(await refused("?from=2026-02-30&to=2026-03-03")).toEqual([400, "invalidRequest", ["from"]]);
    expect(await refused("?from=0000-12-31&to=0001-01-01")).toEqual([400, "invalidRequest", ["from"]]);
    expect((await call(stack.service.url, "GET", "/v1/usage/report?from=0001-01-01&to=0001-01-31", { key: stack.key })).status).toBe(200);
    expect(await refused("?from=2026-03-04&to=2026-03-03")).toEqual([400, "invalidRequest", ["to"]]);
    expect(await refused("?from=2026-01-01&to=2027-01-02")).toEqual([400, "invalidRequest", ["to"]]);
    expect(await refused("?from=2026-03-01&to=2026-04-01&granularity=hour")).toEqual([400, "invalidRequest", ["to"]]);
    expect(await refused("?from=2026-03-01&to=2026-03-02&granularity=year")).toEqual([400, "invalidRequest", ["granularity"]]);
    expect((await call(stack.service.url, "GET", "/v1/usage/report?from=2026-03-01&to=2026-03-02")).status).toBe(401);
  });
});
