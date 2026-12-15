import type { UsagePeriod, UsageReport } from "./managementAPI.js";
import { formatCost } from "./usageCost.js";

export type ReportRow = UsageReport["rows"][number];

export type PeriodRows = UsagePeriod & { rows: ReportRow[] };

export type Granularity = UsagePeriod["granularity"];

export interface UsageSum {
  key: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
  tokenRecords: number;
  estimatedRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

export interface TokenSum extends UsageSum {
  row: ReportRow;
}

export const count = new Intl.NumberFormat("en");

export function estimatedLabel(records: number): string {
  if (records === 1) {
    return "estimated call";
  }
  return "estimated calls";
}

export function estimatedCalls(records: number): string {
  return `${count.format(records)} ${estimatedLabel(records)}`;
}

export const seconds = new Intl.NumberFormat("en", {
  style: "unit",
  unit: "second",
  unitDisplay: "short",
  maximumFractionDigits: 1,
});

export const utcMonth = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});

const utcDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "long",
});

const utcHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const tickDay = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

const tickMonth = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  month: "short",
});

const steps: Record<Granularity, (date: Date) => void> = {
  hour: (date) => date.setUTCHours(date.getUTCHours() + 1),
  day: (date) => date.setUTCDate(date.getUTCDate() + 1),
  week: (date) => date.setUTCDate(date.getUTCDate() + 7),
  month: (date) => date.setUTCMonth(date.getUTCMonth() + 1),
};

function bucketStart(bucket: string, granularity: Granularity): Date {
  if (granularity === "hour") {
    return new Date(bucket);
  }
  return new Date(`${bucket}T00:00:00Z`);
}

export function bucketLabel(bucket: string, granularity: Granularity): string {
  const start = bucketStart(bucket, granularity);
  if (granularity === "hour") {
    return utcHour.format(start);
  }
  if (granularity === "week") {
    return `Week of ${utcDay.format(start)} ${start.getUTCFullYear()}`;
  }
  if (granularity === "month") {
    return utcMonth.format(start);
  }
  return utcDay.format(start);
}

export function bucketTick(bucket: string, granularity: Granularity): string {
  const start = bucketStart(bucket, granularity);
  if (granularity === "month") {
    return tickMonth.format(start);
  }
  return tickDay.format(start);
}

function bucketKey(date: Date, granularity: Granularity): string {
  if (granularity === "hour") {
    return `${date.toISOString().slice(0, 13)}:00:00Z`;
  }
  return date.toISOString().slice(0, 10);
}

function firstBucket(from: string, granularity: Granularity): Date {
  const date = new Date(`${from}T00:00:00Z`);
  if (granularity === "week") {
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  }
  if (granularity === "month") {
    date.setUTCDate(1);
  }
  return date;
}

export function bucketKeys(period: UsagePeriod): string[] {
  const end = new Date(`${period.to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  const keys: string[] = [];
  const step = steps[period.granularity];
  for (
    const date = firstBucket(period.from, period.granularity);
    date < end;
    step(date)
  ) {
    keys.push(bucketKey(date, period.granularity));
  }
  return keys;
}

export function tokenRecordsOf(row: ReportRow): number {
  if (row.inputTokens + row.outputTokens === 0) {
    return 0;
  }
  return row.records;
}

export function sumBy(
  rows: ReportRow[],
  keyOf: (row: ReportRow) => string,
): TokenSum[] {
  const sums = new Map<string, TokenSum>();
  for (const row of rows) {
    const key = keyOf(row);
    const sum = sums.get(key);
    if (!sum) {
      sums.set(key, {
        key,
        row,
        inputTokens: row.inputTokens,
        cachedInputTokens: row.cachedInputTokens,
        outputTokens: row.outputTokens,
        dictatedSeconds: row.dictatedSeconds,
        tokenRecords: tokenRecordsOf(row),
        estimatedRecords: row.estimatedRecords,
        unpricedRecords: row.unpricedRecords,
        costUSD: row.costUSD,
      });
      continue;
    }
    sum.inputTokens += row.inputTokens;
    sum.cachedInputTokens += row.cachedInputTokens;
    sum.outputTokens += row.outputTokens;
    sum.dictatedSeconds += row.dictatedSeconds;
    sum.tokenRecords += tokenRecordsOf(row);
    sum.estimatedRecords += row.estimatedRecords;
    sum.unpricedRecords += row.unpricedRecords;
    sum.costUSD += row.costUSD;
  }
  return [...sums.values()];
}

export function bucketSums(report: PeriodRows): UsageSum[] {
  const sums = new Map<string, UsageSum>();
  for (const key of bucketKeys(report)) {
    sums.set(key, {
      key,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      dictatedSeconds: 0,
      tokenRecords: 0,
      estimatedRecords: 0,
      unpricedRecords: 0,
      costUSD: 0,
    });
  }
  for (const sum of sumBy(report.rows, (row) => row.bucket)) {
    sums.set(sum.key, sum);
  }
  return [...sums.values()].sort((left, right) =>
    left.key.localeCompare(right.key),
  );
}

export function costCell(sum: UsageSum): string {
  if (sum.inputTokens + sum.outputTokens === 0 && sum.dictatedSeconds > 0) {
    return "Not priced";
  }
  return formatCost(sum);
}

export function usedPercent(used: number, limit: number): number {
  if (limit <= 0) {
    return 0;
  }
  return Math.min(100, (used / limit) * 100);
}
