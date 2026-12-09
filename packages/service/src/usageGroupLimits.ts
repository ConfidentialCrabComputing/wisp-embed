import type pg from "pg";
import { z } from "zod";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { usageGroupIDSchema } from "./fieldSchemas.js";
import type { Keyring } from "./rootKey.js";
import { lockAdmissions } from "./turnLimits.js";
import { nullableNumber, utcBounds } from "./usageLedger.js";
import { usageGroupIDList } from "./usageReports.js";

const maxMonthlyTokenLimit = 1_000_000_000_000;

const monthlyTokenLimitSchema = z.int().min(0).max(maxMonthlyTokenLimit).nullable();

export const usageGroupPolicySchema = z.strictObject({ defaultMonthlyTokenLimit: monthlyTokenLimitSchema, required: z.boolean() });

export const usageGroupLimitSchema = z.strictObject({ usageGroupID: usageGroupIDSchema, monthlyTokenLimit: monthlyTokenLimitSchema });

export const usageGroupReadSchema = z.strictObject({ usageGroupIDs: usageGroupIDList(1) });

export type UsageGroupPolicy = z.output<typeof usageGroupPolicySchema>;

export interface UsageGroupState {
  usageGroupID: string;
  monthlyTokenLimit: number | null;
  limitSource: "group" | "default" | "none";
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number | null;
}

export interface UsageGroupStates {
  month: string;
  groups: UsageGroupState[];
}

interface StateRow {
  position: string;
  month: string;
  group_limit: string | null;
  default_limit: string | null;
  used: string;
  held: string;
}

export async function readUsageGroupPolicy(db: Queryable, organizationID: string): Promise<UsageGroupPolicy> {
  const row = insertedRow(
    await db.query<{ default_limit: string | null; required: boolean }>(
      "SELECT usage_group_monthly_token_limit::text AS default_limit, usage_group_required AS required FROM organizations WHERE organization_id = $1",
      [organizationID],
    ),
  );
  return { defaultMonthlyTokenLimit: nullableNumber(row.default_limit), required: row.required };
}

export async function writeUsageGroupPolicy(pool: pg.Pool, organizationID: string, policy: UsageGroupPolicy): Promise<UsageGroupPolicy> {
  return inTransaction(pool, async (client) => {
    await lockAdmissions(client, organizationID);
    await client.query("UPDATE organizations SET usage_group_monthly_token_limit = $2, usage_group_required = $3 WHERE organization_id = $1", [organizationID, policy.defaultMonthlyTokenLimit, policy.required]);
    return policy;
  });
}

function groupState(usageGroupID: string, row: StateRow): UsageGroupState {
  const usedTokens = Number(row.used);
  const heldTokens = Number(row.held);
  const limited = (limit: string, limitSource: "group" | "default"): UsageGroupState => ({
    usageGroupID,
    monthlyTokenLimit: Number(limit),
    limitSource,
    usedTokens,
    heldTokens,
    remainingTokens: Math.max(0, Number(limit) - usedTokens - heldTokens),
  });
  if (row.group_limit !== null) {
    return limited(row.group_limit, "group");
  }
  if (row.default_limit !== null) {
    return limited(row.default_limit, "default");
  }
  return { usageGroupID, monthlyTokenLimit: null, limitSource: "none", usedTokens, heldTokens, remainingTokens: null };
}

/*
 * Reads, for the usage group IDs the caller names, the limit that applies
 * this UTC month and the tokens used on every Assistant, apart from the live
 * holds of admitted Turns not yet settled. Each ID is hashed as at mint time,
 * so only the caller's own IDs come back and no hash leaves the service.
 */
export async function readUsageGroups(db: Queryable, keyring: Keyring, organizationID: string, usageGroupIDs: string[]): Promise<UsageGroupStates> {
  const result = await db.query<StateRow>(
    `WITH bounds AS (${utcBounds})
     SELECT r.position::text AS position, to_char(b.month_start AT TIME ZONE 'UTC', 'YYYY-MM') AS month,
            l.monthly_token_limit::text AS group_limit, o.usage_group_monthly_token_limit::text AS default_limit,
            (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records u
              WHERE u.organization_id = $1 AND u.usage_group_hash = r.hash AND u.created_at >= b.month_start AND u.created_at < b.month_end)::text AS used,
            (SELECT coalesce(sum(tokens), 0) FROM usage_holds h WHERE h.organization_id = $1 AND h.usage_group_hash = r.hash AND h.expires_at > now())::text AS held
       FROM unnest($2::bytea[]) WITH ORDINALITY AS r(hash, position)
       CROSS JOIN bounds b
       JOIN organizations o ON o.organization_id = $1
       LEFT JOIN usage_group_limits l ON l.organization_id = $1 AND l.usage_group_hash = r.hash
      ORDER BY r.position`,
    [organizationID, usageGroupIDs.map((usageGroupID) => keyring.usageGroupHash(organizationID, usageGroupID))],
  );
  const groups = result.rows.map((row) => {
    const usageGroupID = usageGroupIDs[Number(row.position) - 1];
    if (usageGroupID === undefined) {
      throw new Error("The ledger answered for an ID that was not requested");
    }
    return groupState(usageGroupID, row);
  });
  return { month: insertedRow(result).month, groups };
}

export async function writeUsageGroupLimit(pool: pg.Pool, keyring: Keyring, organizationID: string, request: z.output<typeof usageGroupLimitSchema>): Promise<UsageGroupStates> {
  return inTransaction(pool, async (client) => {
    await lockAdmissions(client, organizationID);
    const hash = keyring.usageGroupHash(organizationID, request.usageGroupID);
    if (request.monthlyTokenLimit === null) {
      await client.query("DELETE FROM usage_group_limits WHERE organization_id = $1 AND usage_group_hash = $2", [organizationID, hash]);
    } else {
      await client.query(
        `INSERT INTO usage_group_limits (organization_id, usage_group_hash, monthly_token_limit) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, usage_group_hash) DO UPDATE SET monthly_token_limit = EXCLUDED.monthly_token_limit`,
        [organizationID, hash, request.monthlyTokenLimit],
      );
    }
    return readUsageGroups(client, keyring, organizationID, [request.usageGroupID]);
  });
}
