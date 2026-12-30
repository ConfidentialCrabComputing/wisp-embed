import type pg from "pg";
import { endUserInScope } from "./conversations.js";
import { inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { conversationScope } from "./entryCodec.js";
import type { ConversationScope } from "./entryCodec.js";
import type { Keyring } from "./rootKey.js";
import type { LiveTurns } from "./runningTurns.js";
import type { SessionTokenClaims } from "./sessionTokens.js";

export interface UsageScope extends ConversationScope {
  usageGroupHash: Buffer | null;
}

export interface UsageRecord {
  turnID: string;
  kind: "turn" | "title";
  attempt: number;
  modelID: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  estimated: boolean;
}

export interface AssistantHold {
  turnID: string;
  tokens: number;
  expiresAt: string;
}

export interface UsageWindows {
  organizationLimit: number;
  organizationUsed: number;
  monthEnd: string;
  usageGroupLimit: number | null;
  usageGroupUsed: number;
  endUserUsed: number;
  assistantDayUsed: number;
  assistantMonthUsed: number;
  assistantHolds: AssistantHold[];
  dayEnd: string;
  liveTurns: LiveTurns;
  concurrencyRetryAt: string;
}

interface WindowRow {
  organization_limit: string;
  organization_used: string;
  month_end: Date;
  usage_group_limit: string | null;
  usage_group_used: string;
  end_user_used: string;
  assistant_day_used: string;
  assistant_month_used: string;
  assistantHolds: { turnID: string; tokens: string; expiresAt: string }[];
  day_end: Date;
  concurrency_retry_at: Date;
}

export const organizationHeld = "(SELECT coalesce(sum(tokens), 0) FROM usage_holds WHERE organization_id = $1 AND expires_at > now())";

export const utcBounds = `SELECT date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
         (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC' AS month_end,
         date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS day_start,
         (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC' AS day_end`;

export function usageScope(keyring: Keyring, claims: Pick<SessionTokenClaims, "organizationID" | "assistantID" | "endUserID" | "usageGroupID">, browserKey?: string): UsageScope {
  let usageGroupHash: Buffer | null = null;
  if (claims.usageGroupID !== undefined) {
    usageGroupHash = keyring.usageGroupHash(claims.organizationID, claims.usageGroupID);
  }
  return { ...conversationScope(keyring, claims, browserKey), usageGroupHash };
}

export async function recordUsage(db: Queryable, scope: UsageScope, records: UsageRecord[]): Promise<void> {
  for (const record of records) {
    await db.query(
      `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING`,
      [record.turnID, record.kind, record.attempt, scope.organizationID, scope.assistantID, scope.endUserHash, scope.usageGroupHash, record.modelID, record.inputTokens, record.cachedInputTokens, record.outputTokens, record.estimated],
    );
  }
}

export const usageAttempts = 10;
export const usageRetryMs = 1_000;

export async function recordInPlaceOfHold(pool: pg.Pool, scope: UsageScope, turnID: string, records: UsageRecord[]): Promise<true> {
  await inTransaction(pool, async (client) => {
    await recordUsage(client, scope, records);
    await releaseHold(client, turnID);
  });
  return true;
}

export async function recordDictation(db: Queryable, scope: UsageScope, dictationID: string, modelID: string, seconds: number): Promise<void> {
  await db.query(
    `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, seconds)
     VALUES ($1, 'dictation', 0, $2, $3, $4, $5, $6, 0, 0, 0, false, $7) ON CONFLICT DO NOTHING`,
    [dictationID, scope.organizationID, scope.assistantID, scope.endUserHash, scope.usageGroupHash, modelID, seconds],
  );
}

export async function placeHold(db: Queryable, scope: UsageScope, turnID: string, tokens: number, seconds: number): Promise<void> {
  await db.query("INSERT INTO usage_holds (turn_id, organization_id, assistant_id, end_user_hash, usage_group_hash, tokens, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))", [
    turnID,
    scope.organizationID,
    scope.assistantID,
    scope.endUserHash,
    scope.usageGroupHash,
    tokens,
    seconds,
  ]);
}

export async function releaseHold(db: Queryable, turnID: string): Promise<void> {
  await db.query("DELETE FROM usage_holds WHERE turn_id = $1", [turnID]);
}

export async function dropExpiredHolds(db: Queryable, organizationID: string): Promise<void> {
  await db.query("DELETE FROM usage_holds WHERE organization_id = $1 AND expires_at <= now()", [organizationID]);
}

const usageGroupHeld = "(SELECT coalesce(sum(tokens), 0) FROM usage_holds WHERE organization_id = $1 AND usage_group_hash = $4 AND expires_at > now())";

const assistantHeld = "(SELECT coalesce(sum(tokens), 0) FROM usage_holds WHERE organization_id = $1 AND assistant_id = $2 AND expires_at > now())";

function assistantUsed(start: string, end: string): string {
  return `((SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records WHERE organization_id = $1 AND assistant_id = $2 AND created_at >= ${start} AND created_at < ${end}) + ${assistantHeld})`;
}

const assistantHoldsJSON = `(SELECT coalesce(json_agg(json_build_object('turnID', turn_id::text, 'tokens', tokens::text, 'expiresAt', expires_at) ORDER BY expires_at, turn_id), '[]'::json)
       FROM usage_holds WHERE organization_id = $1 AND assistant_id = $2 AND expires_at > now())`;

/*
 * Reads, on the database clock, what limits a Turn of this End User: the
 * Organization's tokens this UTC month, the usage group's tokens this UTC
 * month on every Assistant with its limit (its own, else the Organization's
 * default for groups, else none; an ungrouped Turn has none), and the End
 * User's tokens on this Assistant this UTC day, each counting the live holds
 * of admitted Turns not yet settled, and when each window ends. The tokens
 * of the whole Assistant this UTC day and month, with the same holds, and
 * each of those holds with its expiry, are read only for an Assistant that
 * caps them, and are 0 and none otherwise. One statement reads them all, so
 * the windows and the holds come from one snapshot even outside the
 * admission lock.
 */
export async function usageWindows(db: Queryable, scope: UsageScope, assistantCapped: boolean): Promise<Omit<UsageWindows, "liveTurns">> {
  const { rows } = await db.query<WindowRow>(
    `WITH bounds AS (${utcBounds})
     SELECT o.monthly_token_limit::text AS organization_limit,
            ((SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records WHERE organization_id = $1 AND created_at >= b.month_start AND created_at < b.month_end)
              + ${organizationHeld})::text AS organization_used,
            CASE WHEN $4::bytea IS NOT NULL
              THEN coalesce((SELECT monthly_token_limit FROM usage_group_limits WHERE organization_id = $1 AND usage_group_hash = $4), o.usage_group_monthly_token_limit)
            END::text AS usage_group_limit,
            ((SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records WHERE organization_id = $1 AND usage_group_hash = $4 AND created_at >= b.month_start AND created_at < b.month_end)
              + ${usageGroupHeld})::text AS usage_group_used,
            ((SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records WHERE ${endUserInScope} AND created_at >= b.day_start AND created_at < b.day_end)
              + (SELECT coalesce(sum(tokens), 0) FROM usage_holds WHERE ${endUserInScope} AND expires_at > now()))::text AS end_user_used,
            (CASE WHEN $5::boolean THEN ${assistantUsed("b.day_start", "b.day_end")} ELSE 0 END)::text AS assistant_day_used,
            (CASE WHEN $5::boolean THEN ${assistantUsed("b.month_start", "b.month_end")} ELSE 0 END)::text AS assistant_month_used,
            CASE WHEN $5::boolean THEN ${assistantHoldsJSON} ELSE '[]'::json END AS "assistantHolds",
            b.month_end, b.day_end, now() + interval '5 seconds' AS concurrency_retry_at
       FROM organizations o, bounds b WHERE o.organization_id = $1`,
    [scope.organizationID, scope.assistantID, scope.endUserHash, scope.usageGroupHash, assistantCapped],
  );
  const [row] = rows;
  if (!row) {
    throw new Error("The Organization of an admitted Turn no longer exists");
  }
  return {
    organizationLimit: Number(row.organization_limit),
    organizationUsed: Number(row.organization_used),
    monthEnd: row.month_end.toISOString(),
    usageGroupLimit: nullableNumber(row.usage_group_limit),
    usageGroupUsed: Number(row.usage_group_used),
    endUserUsed: Number(row.end_user_used),
    assistantDayUsed: Number(row.assistant_day_used),
    assistantMonthUsed: Number(row.assistant_month_used),
    assistantHolds: row.assistantHolds.map((hold) => ({ turnID: hold.turnID, tokens: Number(hold.tokens), expiresAt: new Date(hold.expiresAt).toISOString() })),
    dayEnd: row.day_end.toISOString(),
    concurrencyRetryAt: row.concurrency_retry_at.toISOString(),
  };
}

export function nullableNumber(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  return Number(value);
}
