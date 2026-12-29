import { z } from "zod";
import type { Principal } from "./apiKeys.js";
import { readAssistantBudgets } from "./assistantBudgets.js";
import type { AssistantBudget } from "./assistantBudgets.js";
import { publicModel } from "./catalogue.js";
import type { Catalogue, CatalogueModel } from "./catalogue.js";
import { insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { endUserIDSchema, isUnique, usageGroupIDSchema } from "./fieldSchemas.js";
import type { Keyring } from "./rootKey.js";
import type { RunningTurns } from "./runningTurns.js";
import { organizationHeld, utcBounds } from "./usageLedger.js";

const dayMilliseconds = 86_400_000;
const maxReportDays = { hour: 31, day: 366, week: 366, month: 366 };
const dateSchema = z.iso.date({ message: "The date is a real date written YYYY-MM-DD" }).refine((date) => date >= "0001-01-01", { message: "The year is 0001 or later" });

function periodDays(period: { from: string; to: string }): number {
  return (Date.parse(period.to) - Date.parse(period.from)) / dayMilliseconds + 1;
}

const fieldsValid = { when: (payload: { issues: unknown[] }) => payload.issues.length === 0 };
const maxRequestedIDs = 100;

const periodShape = { from: dateSchema, to: dateSchema, granularity: z.enum(["hour", "day", "week", "month"]).default("day") };

function withPeriodRules<Schema extends z.ZodType<{ from: string; to: string; granularity: keyof typeof maxReportDays }>>(schema: Schema) {
  return schema
    .refine((period) => periodDays(period) >= 1, { path: ["to"], message: "The end is before the start", ...fieldsValid })
    .refine((period) => periodDays(period) <= maxReportDays[period.granularity], {
      path: ["to"],
      error: (issue) => {
        const granularity = (issue.input as { granularity: keyof typeof maxReportDays }).granularity;
        return `A report by ${granularity} covers at most ${maxReportDays[granularity]} days`;
      },
      ...fieldsValid,
    });
}

export const reportPeriodSchema = withPeriodRules(z.object(periodShape));

export function usageGroupIDList(minimum: number) {
  return z.array(usageGroupIDSchema).min(minimum).max(maxRequestedIDs).refine(isUnique, { message: "A usage group ID is listed twice" });
}

export const endUserReportSchema = withPeriodRules(
  z.strictObject({
    ...periodShape,
    endUserIDs: z.array(endUserIDSchema).max(maxRequestedIDs).refine(isUnique, { message: "An End User ID is listed twice" }).default([]),
    usageGroupIDs: usageGroupIDList(0).default([]),
  }),
).refine((request) => {
  const named = request.endUserIDs.length + request.usageGroupIDs.length;
  return named >= 1 && named <= maxRequestedIDs;
}, {
  message: `The request names 1 to ${maxRequestedIDs} End User and usage group IDs in all`,
  ...fieldsValid,
});

export const usageGroupReportSchema = withPeriodRules(z.strictObject({ ...periodShape, usageGroupIDs: usageGroupIDList(1) }));

export type ReportPeriod = z.output<typeof reportPeriodSchema>;

type TokenCounts = Pick<UsageTotals, "inputTokens" | "cachedInputTokens" | "outputTokens">;

export function tokenCost(tokens: TokenCounts, model: CatalogueModel | undefined): number | null {
  if (tokens.inputTokens + tokens.outputTokens === 0) {
    return 0;
  }
  if (!model) {
    return null;
  }
  const { price } = publicModel(model);
  const freshInput = tokens.inputTokens - tokens.cachedInputTokens;
  const perMillion = freshInput * price.usdPerMillionInputTokens + tokens.cachedInputTokens * price.usdPerMillionCachedInputTokens + tokens.outputTokens * price.usdPerMillionOutputTokens;
  return perMillion / 1_000_000;
}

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
  assistantBudgets: AssistantBudget[];
  unavailableAssistantBudgets: string[];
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
const inReportPeriod = "created_at >= $2::date::timestamp AT TIME ZONE 'UTC' AND created_at < ($3::date + 1)::timestamp AT TIME ZONE 'UTC'";
const reportBucket = "to_char(date_trunc($4, created_at AT TIME ZONE 'UTC'), $5)";

function usageTotals(row: TotalsRow): UsageTotals {
  return { inputTokens: Number(row.input_tokens), cachedInputTokens: Number(row.cached_input_tokens), outputTokens: Number(row.output_tokens), dictatedSeconds: Number(row.seconds) };
}

export async function currentUsage(db: Queryable, keyring: Keyring, runningTurns: RunningTurns, principal: Principal): Promise<CurrentUsage> {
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
  const remainingTokens = Math.max(0, limit - used - Number(organization.held));
  const { budgets, unavailable } = await readAssistantBudgets(db, keyring, runningTurns, principal, remainingTokens);
  return {
    month: organization.month,
    organization: { monthlyTokenLimit: limit, usedTokens: used, remainingTokens },
    assistants: assistants.rows.map((assistant) => ({ assistantID: assistant.assistant_id, ...usageTotals(assistant) })),
    assistantBudgets: budgets,
    unavailableAssistantBudgets: unavailable,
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

type PricedTotals = UsageTotals & { records: number; estimatedRecords: number; unpricedRecords: number; costUSD: number };

export type UsageReport = ReportPeriod & {
  organization: PricedTotals;
  rows: (PricedTotals & { bucket: string; assistantID: string; modelID: string })[];
};

type ReportRow = TotalsRow & { bucket: string; assistantID: string; modelID: string; records: string; estimatedRecords: string };

const bucketFormats = { hour: 'YYYY-MM-DD"T"HH24":00:00Z"', day: "YYYY-MM-DD", week: "YYYY-MM-DD", month: "YYYY-MM-DD" };

function pricedTotals(row: ReportRow, catalogue: Catalogue): PricedTotals {
  const totals = usageTotals(row);
  const records = Number(row.records);
  const priced = { ...totals, records, estimatedRecords: Number(row.estimatedRecords), unpricedRecords: 0, costUSD: 0 };
  const cost = tokenCost(totals, catalogue.find(row.modelID));
  if (cost === null) {
    return { ...priced, unpricedRecords: records };
  }
  return { ...priced, costUSD: cost };
}

function addTotals(sum: PricedTotals, row: PricedTotals): PricedTotals {
  return {
    inputTokens: sum.inputTokens + row.inputTokens,
    cachedInputTokens: sum.cachedInputTokens + row.cachedInputTokens,
    outputTokens: sum.outputTokens + row.outputTokens,
    dictatedSeconds: sum.dictatedSeconds + row.dictatedSeconds,
    records: sum.records + row.records,
    estimatedRecords: sum.estimatedRecords + row.estimatedRecords,
    unpricedRecords: sum.unpricedRecords + row.unpricedRecords,
    costUSD: sum.costUSD + row.costUSD,
  };
}

const noUsage: PricedTotals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, dictatedSeconds: 0, records: 0, estimatedRecords: 0, unpricedRecords: 0, costUSD: 0 };

export async function usageReport(db: Queryable, catalogue: Catalogue, principal: Principal, period: ReportPeriod): Promise<UsageReport> {
  const { rows } = await db.query<ReportRow>(
    `SELECT ${reportBucket} AS bucket, assistant_id AS "assistantID", model_id AS "modelID", ${totals},
            count(*)::text AS records, count(*) FILTER (WHERE estimated)::text AS "estimatedRecords"
       FROM usage_records
      WHERE organization_id = $1 AND ${inReportPeriod}
      GROUP BY 1, assistant_id, model_id
      ORDER BY 1, assistant_id, model_id`,
    [principal.organizationID, period.from, period.to, period.granularity, bucketFormats[period.granularity]],
  );
  const priced = rows.map((row) => ({ bucket: row.bucket, assistantID: row.assistantID, modelID: row.modelID, ...pricedTotals(row, catalogue) }));
  const visible = priced.filter((row) => principal.assistantIDs === null || principal.assistantIDs.includes(row.assistantID));
  return { ...period, organization: priced.reduce<PricedTotals>(addTotals, noUsage), rows: visible };
}

export type EndUserReportRequest = z.output<typeof endUserReportSchema>;

type Subject = { endUserID: string } | { usageGroupID: string };

function subjectAt(subjects: Subject[], position: number): Subject {
  const subject = subjects[position - 1];
  if (!subject) {
    throw new Error("The ledger answered for an ID that was not requested");
  }
  return subject;
}

export type EndUserUsageReport = ReportPeriod & {
  rows: (PricedTotals & Subject & { bucket: string; assistantID: string; modelID: string })[];
};

/*
 * Reads the usage of the End User and usage group IDs the caller names. Each
 * ID is hashed as at mint time and matched against the ledger, so only the
 * caller's own IDs come back and no hash leaves the service. A ledger row of
 * an End User in a requested group counts once under each.
 */
export async function endUserUsageReport(db: Queryable, catalogue: Catalogue, keyring: Keyring, principal: Principal, request: EndUserReportRequest): Promise<EndUserUsageReport> {
  const { organizationID } = principal;
  const matched = (column: string, hashes: string, offset: string) =>
    `SELECT ${offset} + array_position(${hashes}, ${column}) AS position, ${reportBucket} AS bucket, assistant_id AS "assistantID", model_id AS "modelID", ${totals},
            count(*)::text AS records, count(*) FILTER (WHERE estimated)::text AS "estimatedRecords"
       FROM usage_records
      WHERE organization_id = $1 AND ${column} = ANY(${hashes}) AND ${inReportPeriod}
        AND ($8::uuid[] IS NULL OR assistant_id = ANY($8::uuid[]))
      GROUP BY 1, 2, assistant_id, model_id`;
  const { rows } = await db.query<ReportRow & { position: number }>(
    `${matched("end_user_hash", "$6::bytea[]", "0")} UNION ALL ${matched("usage_group_hash", "$7::bytea[]", "cardinality($6::bytea[])")} ORDER BY 1, 2, 3, 4`,
    [
      organizationID,
      request.from,
      request.to,
      request.granularity,
      bucketFormats[request.granularity],
      request.endUserIDs.map((endUserID) => keyring.endUserHash(organizationID, endUserID)),
      request.usageGroupIDs.map((usageGroupID) => keyring.usageGroupHash(organizationID, usageGroupID)),
      principal.assistantIDs,
    ],
  );
  const subjects: Subject[] = [...request.endUserIDs.map((endUserID) => ({ endUserID })), ...request.usageGroupIDs.map((usageGroupID) => ({ usageGroupID }))];
  return {
    from: request.from,
    to: request.to,
    granularity: request.granularity,
    rows: rows.map((row) => ({ ...subjectAt(subjects, row.position), bucket: row.bucket, assistantID: row.assistantID, modelID: row.modelID, ...pricedTotals(row, catalogue) })),
  };
}
