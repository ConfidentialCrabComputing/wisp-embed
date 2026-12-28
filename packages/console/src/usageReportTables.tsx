import { Fragment } from "react";
import type { AssistantLookup } from "./assistantLookup.js";
import { assistantName } from "./assistantLookup.js";
import type { Model } from "./assistantForm.js";
import { modelLabel } from "./modelLabels.js";
import { UsageChart } from "./usageChart.js";
import { formatEstimate } from "./usageCost.js";
import {
  bucketLabel,
  costCell,
  count,
  estimatedCalls,
  seconds,
  sumBy,
  tokenRecordsOf,
} from "./usageSums.js";
import type {
  Granularity,
  PeriodRows,
  ReportRow,
  TokenSum,
} from "./usageSums.js";

interface PeriodTotal {
  tokens: number;
  cachedInputTokens: number;
  dictatedSeconds: number;
  tokenRecords: number;
  estimatedRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

export const granularityLabels: Record<Granularity, string> = {
  hour: "Hour",
  day: "Day",
  week: "Week",
  month: "Month",
};

const utcDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
});

export function periodDates(period: { from: string; to: string }): {
  start: string;
  end: string;
} {
  return {
    start: utcDate.format(new Date(`${period.from}T00:00:00Z`)),
    end: utcDate.format(new Date(`${period.to}T00:00:00Z`)),
  };
}

export function granularityName(granularity: Granularity): string {
  return granularityLabels[granularity].toLowerCase();
}

function periodTotal(rows: ReportRow[]): PeriodTotal {
  const total = {
    tokens: 0,
    cachedInputTokens: 0,
    dictatedSeconds: 0,
    tokenRecords: 0,
    estimatedRecords: 0,
    unpricedRecords: 0,
    costUSD: 0,
  };
  for (const row of rows) {
    total.tokens += row.inputTokens + row.outputTokens;
    total.cachedInputTokens += row.cachedInputTokens;
    total.dictatedSeconds += row.dictatedSeconds;
    total.tokenRecords += tokenRecordsOf(row);
    total.estimatedRecords += row.estimatedRecords;
    total.unpricedRecords += row.unpricedRecords;
    total.costUSD += row.costUSD;
  }
  return total;
}

function totalCost(total: PeriodTotal): string {
  if (total.tokens === 0 && total.dictatedSeconds > 0) {
    return "Not priced";
  }
  return formatEstimate(total);
}

function rowName(lookup: AssistantLookup, assistantID: string): string {
  const name = assistantName(lookup, assistantID);
  if (lookup.kind === "loaded" && !lookup.names.has(assistantID)) {
    return `${name} ${assistantID.slice(0, 8)}`;
  }
  return name;
}

function EstimateNote({ records }: { records: number }) {
  if (records === 0) {
    return null;
  }
  return (
    <>
      {" "}
      <small className="estimate-note">includes {estimatedCalls(records)}</small>
    </>
  );
}

function PeriodEstimates({ records }: { records: number }) {
  if (records === 0) {
    return null;
  }
  return (
    <p className="helper-text">
      Includes {estimatedCalls(records)}. An estimated call ended without a
      usage report, so the service estimated its tokens.
    </p>
  );
}

function TokenCells({ sum }: { sum: TokenSum }) {
  return (
    <>
      <td className="number">{count.format(sum.inputTokens)}</td>
      <td className="number">{count.format(sum.cachedInputTokens)}</td>
      <td className="number">{count.format(sum.outputTokens)}</td>
      <td className="number">
        {count.format(sum.inputTokens + sum.outputTokens)}
        <EstimateNote records={sum.estimatedRecords} />
      </td>
      <td className="number">{seconds.format(sum.dictatedSeconds)}</td>
      <td className="number">{costCell(sum)}</td>
    </>
  );
}

function EmptyRow({ columns }: { columns: number }) {
  return (
    <tr>
      <td colSpan={columns} className="empty-cell">
        No usage in this period.
      </td>
    </tr>
  );
}

export function ReportTables({
  lookup,
  models,
  report,
}: {
  lookup: AssistantLookup;
  models: Model[];
  report: PeriodRows;
}) {
  const { start, end } = periodDates(report);
  const total = periodTotal(report.rows);
  const unit = granularityName(report.granularity);
  const byName = (left: TokenSum, right: TokenSum) =>
    rowName(lookup, left.row.assistantID).localeCompare(
      rowName(lookup, right.row.assistantID),
    ) ||
    left.row.assistantID.localeCompare(right.row.assistantID) ||
    modelLabel(models, left.row.modelID).localeCompare(
      modelLabel(models, right.row.modelID),
    );
  const assistants = sumBy(
    report.rows,
    (row) => `${row.assistantID}/${row.modelID}`,
  ).sort(byName);
  const perAssistant = new Map(
    sumBy(report.rows, (row) => row.assistantID).map((sum) => [sum.key, sum]),
  );
  const modelCount = (assistantID: string) =>
    assistants.filter((sum) => sum.row.assistantID === assistantID).length;
  const buckets = sumBy(report.rows, (row) => row.bucket);
  let assistantRows = <EmptyRow columns={8} />;
  let bucketRows = <EmptyRow columns={7} />;
  if (assistants.length > 0) {
    assistantRows = (
      <>
        {assistants.map((sum, index) => {
          const { assistantID } = sum.row;
          const subtotal = perAssistant.get(assistantID);
          const closes =
            assistants[index + 1]?.row.assistantID !== assistantID &&
            modelCount(assistantID) > 1;
          return (
            <Fragment key={sum.key}>
              <tr>
                <td>{rowName(lookup, assistantID)}</td>
                <td>{modelLabel(models, sum.row.modelID)}</td>
                <TokenCells sum={sum} />
              </tr>
              {closes && subtotal && (
                <tr className="subtotal">
                  <td>{rowName(lookup, assistantID)}</td>
                  <td>All models</td>
                  <TokenCells sum={subtotal} />
                </tr>
              )}
            </Fragment>
          );
        })}
      </>
    );
    bucketRows = (
      <>
        {buckets.map((sum) => (
          <tr key={sum.key}>
            <td>{bucketLabel(sum.key, report.granularity)}</td>
            <TokenCells sum={sum} />
          </tr>
        ))}
      </>
    );
  }
  return (
    <>
      <p className="period" aria-label="Period">
        From {start} to {end} (UTC)
      </p>
      <dl className="stat-grid period-grid" aria-label="Period total">
        <div className="stat-card">
          <dt>Tokens</dt>
          <dd>{count.format(total.tokens)}</dd>
        </div>
        <div className="stat-card">
          <dt>Cached input</dt>
          <dd>{count.format(total.cachedInputTokens)}</dd>
        </div>
        <div className="stat-card">
          <dt>Dictation</dt>
          <dd>{seconds.format(total.dictatedSeconds)}</dd>
        </div>
        <div className="stat-card">
          <dt>Est. cost</dt>
          <dd>{totalCost(total)}</dd>
        </div>
      </dl>
      <PeriodEstimates records={total.estimatedRecords} />
      <UsageChart report={report} />
      <table className="visually-hidden" aria-label={`Usage per ${unit}`}>
        <thead>
          <tr>
            <th>{granularityLabels[report.granularity]}</th>
            <th>Input tokens</th>
            <th>Cached input</th>
            <th>Output tokens</th>
            <th>Total tokens</th>
            <th>Dictation</th>
            <th>Est. cost</th>
          </tr>
        </thead>
        <tbody>{bucketRows}</tbody>
      </table>
      <section className="usage-assistants">
        <h3>Per Assistant and model</h3>
        <table className="usage-table" aria-label="Usage per Assistant">
          <thead>
            <tr>
              <th>Assistant</th>
              <th>Model</th>
              <th className="number">Input tokens</th>
              <th className="number">Cached input</th>
              <th className="number">Output tokens</th>
              <th className="number">Total tokens</th>
              <th className="number">Dictation</th>
              <th className="number">Est. cost</th>
            </tr>
          </thead>
          <tbody>{assistantRows}</tbody>
        </table>
      </section>
    </>
  );
}
