import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { inTransaction } from "../../src/database.js";
import { dropOtherDays, expiredDictationUsage, secondsLeft, settleSeconds, takeSeconds } from "../../src/dictationUsage.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL, max: 6 });

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function take(operationID: string, wanted: number, least: number, limit: number) {
  return inTransaction(database, (client) => takeSeconds(client, { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, operationID, wanted: () => wanted, least, limit }));
}

async function nextUTCMidnight(): Promise<string> {
  const { rows } = await database.query<{ midnight: Date }>("SELECT ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS midnight");
  return (rows[0]?.midnight ?? new Date()).toISOString();
}

describe("the journal of dictation seconds", () => {
  it("grants what the other operations leave, keeps an operation's total when it gets less than its least, and counts a repeated take once", async () => {
    const first = randomUUID();
    const second = randomUUID();
    const retryAt = await nextUTCMidnight();
    expect(await take(first, 6, 1, 10)).toMatchObject({ granted: 6, retryAt });
    expect(await take(first, 6, 1, 10)).toMatchObject({ granted: 6 });
    expect(await take(second, 120, 5, 10)).toMatchObject({ granted: 0 });
    expect(await take(second, 120, 3, 10)).toMatchObject({ granted: 4 });
    expect(await take(first, 8, 0, 10)).toMatchObject({ granted: 6 });
    expect(await secondsLeft(database, stack.assistant.assistantID, 10)).toEqual({ left: 0, retryAt });
  });

  it("lets concurrent takes of one Assistant grant no more than its limit in all", async () => {
    const grants = await Promise.all(Array.from({ length: 6 }, () => take(randomUUID(), 3, 1, 10)));
    expect(grants.reduce((total, grant) => total + grant.granted, 0)).toBe(10);
  });

  it("starts each UTC day with the whole limit, whatever the Assistant and the same operation held the day before", async () => {
    const operationID = randomUUID();
    await database.query("INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - 1, $3, 10), ($1, $2, (now() AT TIME ZONE 'UTC')::date - 1, $4, 10)", [stack.organization.organizationID, stack.assistant.assistantID, randomUUID(), operationID]);
    expect(await secondsLeft(database, stack.assistant.assistantID, 10)).toMatchObject({ left: 10 });
    expect(await take(operationID, 6, 1, 10)).toMatchObject({ granted: 6 });
    expect(await take(randomUUID(), 4, 4, 10)).toMatchObject({ granted: 4 });
    expect(await secondsLeft(database, stack.assistant.assistantID, 10)).toMatchObject({ left: 0 });
  });

  it("raises an operation's total on the day the take names, within what that day leaves", async () => {
    const operationID = randomUUID();
    const { rows } = await database.query<{ day: string }>("SELECT ((now() AT TIME ZONE 'UTC')::date - 1)::text AS day");
    const yesterday = rows[0]?.day ?? "";
    await database.query("INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, $3::date, $4, 3), ($1, $2, $3::date, $5, 4)", [stack.organization.organizationID, stack.assistant.assistantID, yesterday, operationID, randomUUID()]);
    const raise = { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, operationID, wanted: () => 81, least: 0, limit: 10, day: yesterday };
    expect(await inTransaction(database, (client) => takeSeconds(client, raise))).toMatchObject({ granted: 6, day: yesterday });
    const { rows: held } = await database.query<{ day: string; seconds: number }>("SELECT day::text AS day, seconds FROM dictation_usage WHERE operation_id = $1", [operationID]);
    expect(held).toEqual([{ day: yesterday, seconds: 6 }]);
    expect(await secondsLeft(database, stack.assistant.assistantID, 10)).toMatchObject({ left: 10 });
  });

  it("sets an operation's total down to what it used, and drops the days before yesterday", async () => {
    const operationID = randomUUID();
    const { day } = await take(operationID, 120, 3, 200);
    await settleSeconds(database, operationID, day, 4);
    expect(await secondsLeft(database, stack.assistant.assistantID, 200)).toMatchObject({ left: 196 });
    await database.query("INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - 2, $3, 9), ($1, $2, (now() AT TIME ZONE 'UTC')::date - 1, $4, 9)", [stack.organization.organizationID, stack.assistant.assistantID, randomUUID(), randomUUID()]);
    await database.query(expiredDictationUsage);
    const { rows } = await database.query<{ seconds: number }>("SELECT seconds FROM dictation_usage WHERE assistant_id = $1 ORDER BY seconds", [stack.assistant.assistantID]);
    expect(rows.map((row) => row.seconds)).toEqual([4, 9]);
  });

  it("sets to zero the days of an operation outside the days it knows", async () => {
    const operationID = randomUUID();
    const { day } = await take(operationID, 5, 0, 200);
    await database.query("INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - 1, $3, 7)", [stack.organization.organizationID, stack.assistant.assistantID, operationID]);
    await dropOtherDays(database, operationID, [day]);
    const { rows } = await database.query<{ seconds: number }>("SELECT seconds FROM dictation_usage WHERE operation_id = $1 ORDER BY day", [operationID]);
    expect(rows.map((row) => row.seconds)).toEqual([0, 5]);
    await dropOtherDays(database, operationID, []);
    expect(await secondsLeft(database, stack.assistant.assistantID, 200)).toMatchObject({ left: 200 });
  });

  it("is deleted with its Organization", async () => {
    await take(randomUUID(), 5, 1, 10);
    await database.query("DELETE FROM organizations WHERE organization_id = $1", [stack.organization.organizationID]);
    const { rows } = await database.query("SELECT 1 FROM dictation_usage WHERE organization_id = $1", [stack.organization.organizationID]);
    expect(rows).toEqual([]);
  });
});
