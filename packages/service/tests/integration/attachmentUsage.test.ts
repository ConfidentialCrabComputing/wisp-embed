import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { chargeAttachments, expiredAttachmentUsage } from "../../src/attachmentUsage.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function charge(bytes: number, limit: number) {
  return chargeAttachments(database, { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, bytes, limit });
}

async function charged(): Promise<number> {
  const { rows } = await database.query<{ bytes: string }>("SELECT coalesce(sum(bytes), 0)::text AS bytes FROM attachment_usage WHERE assistant_id = $1", [stack.assistant.assistantID]);
  return Number(rows[0]?.bytes);
}

async function nextUTCMidnight(): Promise<string> {
  const { rows } = await database.query<{ midnight: Date }>("SELECT ((now() AT TIME ZONE 'UTC')::date + 1)::timestamp AT TIME ZONE 'UTC' AS midnight");
  return (rows[0]?.midnight ?? new Date()).toISOString();
}

describe("the daily attachment budget", () => {
  it("refuses a charge larger than the whole limit for good, with no retry time, and stores nothing", async () => {
    expect(await charge(101, 100)).toEqual({ state: "exceedsBudget" });
    expect(await charge(100, 100)).toEqual({ state: "charged" });
    expect(await charge(101, 100)).toEqual({ state: "exceedsBudget" });
    expect(await charged()).toBe(100);
  });

  it("adds charges up to the limit exactly, then refuses the next one until the next UTC day", async () => {
    expect(await charge(60, 100)).toEqual({ state: "charged" });
    expect(await charge(40, 100)).toEqual({ state: "charged" });
    expect(await charge(1, 100)).toEqual({ state: "exhausted", retryAt: await nextUTCMidnight() });
    expect(await charged()).toBe(100);
  });

  it("charges an Assistant whose row a deletion already removed, since nothing waits on the Assistant", async () => {
    const assistantID = "00000000-0000-4000-8000-00000000dead";
    expect(await chargeAttachments(database, { organizationID: stack.organization.organizationID, assistantID, bytes: 10, limit: 100 })).toEqual({ state: "charged" });
    await database.query("DELETE FROM attachment_usage WHERE assistant_id = $1", [assistantID]);
  });

  it("never lets charges made at once pass the limit together", async () => {
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => charge(10, 55)));
    expect(outcomes.filter((outcome) => outcome.state === "charged")).toHaveLength(5);
    expect(await charged()).toBe(50);
  });

  it("counts bytes past 2 GiB, and keeps yesterday's day while the sweep deletes the older ones", async () => {
    expect(await charge(3 * 1024 ** 3, 10 * 1024 ** 3)).toEqual({ state: "charged" });
    const insert = "INSERT INTO attachment_usage (organization_id, assistant_id, day, bytes) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date - $3::int, 1)";
    for (const daysAgo of [1, 2, 30]) {
      await database.query(insert, [stack.organization.organizationID, stack.assistant.assistantID, daysAgo]);
    }
    await database.query(expiredAttachmentUsage);
    expect(await charged()).toBe(3 * 1024 ** 3 + 1);
  });
});
