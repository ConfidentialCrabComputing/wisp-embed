import type { Principal } from "./apiKeys.js";
import { insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { organizationHeld, utcBounds } from "./usageLedger.js";

interface UsageTotals {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
}

export interface CurrentUsage {
  month: string;
  organization: { monthlyTokenLimit: number; usedTokens: number; remainingTokens: number };
  assistants: (UsageTotals & { assistantID: string })[];
}

export interface MonthlyReport {
  month: string;
  rows: (UsageTotals & { organizationID: string; assistantID: string; modelID: string; records: number; estimatedRecords: number })[];
}

interface TotalsRow {
  input_tokens: string;
  cached_input_tokens: string;
  output_tokens: string;
  seconds: string;
}

const totals =
  "sum(input_tokens)::text AS input_tokens, sum(cached_input_tokens)::text AS cached_input_tokens, sum(output_tokens)::text AS output_tokens, coalesce(sum(seconds), 0)::text AS seconds";
const thisMonth = "created_at >= b.month_start AND created_at < b.month_end";

function usageTotals(row: TotalsRow): UsageTotals {
  return { inputTokens: Number(row.input_tokens), cachedInputTokens: Number(row.cached_input_tokens), outputTokens: Number(row.output_tokens), dictatedSeconds: Number(row.seconds) };
}

export async function currentUsage(db: Queryable, principal: Principal): Promise<CurrentUsage> {
  const organization = insertedRow(
    await db.query<{ month: string; monthly_token_limit: string; used: string; held: string }>(
      `WITH bounds AS (${utcBounds})
       SELECT to_char(b.month_start AT TIME ZONE 'UTC', 'YYYY-MM') AS month, o.monthly_token_limit::text AS monthly_token_limit,
              (SELECT coalesce(sum(input_tokens + output_tokens), 0) FROM usage_records WHERE organization_id = $1 AND ${thisMonth})::text AS used,
              ${organizationHeld}::text AS held
         FROM organizations o, bounds b WHERE o.organization_id = $1`,
      [principal.organizationID],
    ),
  );
  const assistants = await db.query<TotalsRow & { assistant_id: string }>(
    `WITH bounds AS (${utcBounds})
     SELECT assistant_id, ${totals} FROM usage_records, bounds b
      WHERE organization_id = $1 AND ${thisMonth} AND ($2::uuid[] IS NULL OR assistant_id = ANY($2::uuid[]))
      GROUP BY assistant_id ORDER BY assistant_id`,
    [principal.organizationID, principal.assistantIDs],
  );
  const limit = Number(organization.monthly_token_limit);
  const used = Number(organization.used);
  return {
    month: organization.month,
    organization: { monthlyTokenLimit: limit, usedTokens: used, remainingTokens: Math.max(0, limit - used - Number(organization.held)) },
    assistants: assistants.rows.map((assistant) => ({ assistantID: assistant.assistant_id, ...usageTotals(assistant) })),
  };
}

export async function monthlyReport(db: Queryable, month: string | undefined): Promise<MonthlyReport> {
  let chosen = month;
  if (chosen === undefined) {
    chosen = insertedRow(await db.query<{ month: string }>("SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') AS month")).month;
  }
  const { rows } = await db.query<TotalsRow & { organization_id: string; assistant_id: string; model_id: string; records: string; estimated_records: string }>(
    `WITH b AS (SELECT ($1 || '-01')::timestamp AT TIME ZONE 'UTC' AS month_start, (($1 || '-01')::timestamp + interval '1 month') AT TIME ZONE 'UTC' AS month_end)
     SELECT organization_id, assistant_id, model_id, ${totals}, count(*)::text AS records, count(*) FILTER (WHERE estimated)::text AS estimated_records
       FROM usage_records, b WHERE ${thisMonth}
      GROUP BY organization_id, assistant_id, model_id
      ORDER BY organization_id, assistant_id, model_id`,
    [chosen],
  );
  return {
    month: chosen,
    rows: rows.map((row) => ({
      organizationID: row.organization_id,
      assistantID: row.assistant_id,
      modelID: row.model_id,
      ...usageTotals(row),
      records: Number(row.records),
      estimatedRecords: Number(row.estimated_records),
    })),
  };
}
