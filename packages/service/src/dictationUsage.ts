import type pg from "pg";
import type { Queryable } from "./database.js";

export interface SecondsTake {
  organizationID: string;
  assistantID: string;
  operationID: string;
  wanted: (day: string) => number;
  least: number;
  limit: number;
  day?: string;
}

export interface SecondsGrant {
  granted: number;
  day: string;
  retryAt: string;
}

export const dictationBudgetExhausted = "dictationBudgetExhausted";

export const dictationExceedsAssistantBudget = "dictationExceedsAssistantBudget";

const utcDay = "(now() AT TIME ZONE 'UTC')::date";

const nextUTCMidnight = `(${utcDay} + 1)::timestamp AT TIME ZONE 'UTC'`;

/*
 * Sets the seconds one operation (a clip or a realtime acceptance) holds of
 * its Assistant's allowance on this UTC day, as an absolute total, so a
 * write that is tried again after an unknown result never counts twice.
 * Under a lock on the Assistant and the day, it grants the total wanted for
 * that day, or what the other operations leave of the limit, and keeps the
 * total it had when that is less than the least it accepts. The day, unless
 * the take names one, comes from the database's clock, and the retry time is
 * always today's next UTC midnight. The caller holds a transaction.
 */
export async function takeSeconds(db: Queryable, take: SecondsTake): Promise<SecondsGrant> {
  const { rows: clock } = await db.query<{ day: string; retryAt: Date }>(`SELECT ${utcDay}::text AS day, ${nextUTCMidnight} AS "retryAt"`);
  const day = take.day ?? clock[0]?.day ?? "";
  const retryAt = (clock[0]?.retryAt ?? new Date()).toISOString();
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text || $2::text, 0))", [take.assistantID, day]);
  const { rows } = await db.query<{ others: number; mine: number }>(
    `SELECT coalesce(sum(seconds) FILTER (WHERE operation_id <> $3), 0)::int AS others, coalesce(max(seconds) FILTER (WHERE operation_id = $3), 0)::int AS mine
     FROM dictation_usage WHERE assistant_id = $1 AND day = $2::date`,
    [take.assistantID, day, take.operationID],
  );
  const others = rows[0]?.others ?? 0;
  const mine = rows[0]?.mine ?? 0;
  const allowed = Math.min(take.wanted(day), take.limit - others);
  if (allowed < take.least || allowed <= mine) {
    return { granted: mine, day, retryAt };
  }
  await db.query(
    `INSERT INTO dictation_usage (organization_id, assistant_id, day, operation_id, seconds) VALUES ($1, $2, $3::date, $4, $5)
     ON CONFLICT (operation_id, day) DO UPDATE SET seconds = GREATEST(dictation_usage.seconds, EXCLUDED.seconds)`,
    [take.organizationID, take.assistantID, day, take.operationID, allowed],
  );
  return { granted: allowed, day, retryAt };
}

export async function takeSecondsOn(client: pg.PoolClient, take: SecondsTake): Promise<SecondsGrant> {
  await client.query("BEGIN");
  try {
    const grant = await takeSeconds(client, take);
    await client.query("COMMIT");
    return grant;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

export async function settleSeconds(db: Queryable, operationID: string, day: string, seconds: number): Promise<void> {
  await db.query("UPDATE dictation_usage SET seconds = $3 WHERE operation_id = $1 AND day = $2::date", [operationID, day, seconds]);
}

export async function dropOtherDays(db: Queryable, operationID: string, days: readonly string[]): Promise<void> {
  await db.query("UPDATE dictation_usage SET seconds = 0 WHERE operation_id = $1 AND NOT (day = ANY($2::date[]))", [operationID, days]);
}

export async function secondsLeft(db: Queryable, assistantID: string, limit: number): Promise<{ left: number; retryAt: string }> {
  const { rows } = await db.query<{ used: number; retryAt: Date }>(
    `SELECT coalesce((SELECT sum(seconds) FROM dictation_usage WHERE assistant_id = $1 AND day = ${utcDay}), 0)::int AS used, ${nextUTCMidnight} AS "retryAt"`,
    [assistantID],
  );
  return { left: limit - (rows[0]?.used ?? 0), retryAt: (rows[0]?.retryAt ?? new Date()).toISOString() };
}

export const expiredDictationUsage = `DELETE FROM dictation_usage WHERE day < ${utcDay} - 1`;
