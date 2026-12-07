import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { RefreshButton, useRefreshEpoch } from "./refresh.js";
import { assistantName, useAssistantLookup } from "./assistantLookup.js";
import type { AssistantLookup } from "./assistantLookup.js";
import type { Model } from "./assistantForm.js";
import type {
  ManagementAPI,
  Outcome,
  Usage,
  UsageReport,
} from "./managementAPI.js";
import { modelLabel } from "./modelLabels.js";
import { currentMonth } from "./operatorUsageScreen.js";
import { Select } from "./select.js";
import type { SelectOption } from "./select.js";
import { addCost, formatCost, formatEstimate } from "./usageCost.js";
import { refusalMessage } from "./workspaceMessages.js";

type ReportRow = UsageReport["rows"][number];

interface TokenSum {
  key: string;
  row: ReportRow;
  inputTokens: number;
  outputTokens: number;
  costUSD: number | null;
}

const count = new Intl.NumberFormat("en");

const pickableMonths = 12;

const utcDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
});

const utcMonth = new Intl.DateTimeFormat("en-GB", {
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

function usedPercent(used: number, limit: number): number {
  if (limit <= 0) {
    return 0;
  }
  return Math.min(100, (used / limit) * 100);
}

export function monthDates(month: string): { start: string; end: string } {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return {
    start: utcDate.format(new Date(Date.UTC(year, number - 1, 1))),
    end: utcDate.format(new Date(Date.UTC(year, number, 0))),
  };
}

export function monthPeriod(month: string): { from: string; to: string } {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return {
    from: `${month}-01`,
    to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
}

export function recentMonths(now = new Date()): SelectOption[] {
  const months: SelectOption[] = [];
  for (let back = 0; back < pickableMonths; back += 1) {
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1),
    );
    months.push({
      value: start.toISOString().slice(0, 7),
      label: utcMonth.format(start),
    });
  }
  return months;
}

function sumBy(
  rows: ReportRow[],
  keyOf: (row: ReportRow) => string,
): TokenSum[] {
  const sums = new Map<string, TokenSum>();
  for (const row of rows) {
    if (row.inputTokens + row.outputTokens === 0) {
      continue;
    }
    const key = keyOf(row);
    const sum = sums.get(key);
    if (!sum) {
      sums.set(key, {
        key,
        row,
        inputTokens: row.inputTokens,
        outputTokens: row.outputTokens,
        costUSD: row.costUSD,
      });
      continue;
    }
    sum.inputTokens += row.inputTokens;
    sum.outputTokens += row.outputTokens;
    sum.costUSD = addCost(sum.costUSD, row.costUSD);
  }
  return [...sums.values()];
}

function loaded<T>(
  outcome: Outcome<T> | undefined,
  subject: string,
  show: (value: T) => ReactElement,
): ReactElement {
  if (outcome === undefined) {
    return <p className="helper-text loading">Loading {subject}…</p>;
  }
  if (outcome.kind === "ok") {
    return show(outcome.value);
  }
  if (outcome.kind === "refused") {
    return (
      <p className="error" role="alert">
        {refusalMessage(outcome)}
      </p>
    );
  }
  return (
    <p className="error" role="alert">
      The {subject} could not be loaded.
    </p>
  );
}

function TokenCells({ sum }: { sum: TokenSum }) {
  return (
    <>
      <td className="number">{count.format(sum.inputTokens)}</td>
      <td className="number">{count.format(sum.outputTokens)}</td>
      <td className="number">
        {count.format(sum.inputTokens + sum.outputTokens)}
      </td>
      <td className="number">{formatCost(sum.costUSD)}</td>
    </>
  );
}

function EmptyRow({ columns }: { columns: number }) {
  return (
    <tr>
      <td colSpan={columns} className="empty-cell">
        No usage in this month.
      </td>
    </tr>
  );
}

function MonthLimit({ usage }: { usage: Usage }) {
  const { organization } = usage;
  return (
    <>
      <dl className="stat-grid" aria-label="Organization limit">
        <div className="stat-card">
          <dt>Monthly limit</dt>
          <dd>{count.format(organization.monthlyTokenLimit)} tokens</dd>
        </div>
        <div className="stat-card">
          <dt>Used this month</dt>
          <dd>{count.format(organization.usedTokens)} tokens</dd>
        </div>
        <div className="stat-card">
          <dt>Remaining</dt>
          <dd>{count.format(organization.remainingTokens)} tokens</dd>
        </div>
      </dl>
      <div className="usage-bar" aria-hidden="true">
        <span
          style={{
            width: `${usedPercent(organization.usedTokens, organization.monthlyTokenLimit)}%`,
          }}
        />
      </div>
    </>
  );
}

function ReportTables({
  lookup,
  models,
  report,
}: {
  lookup: AssistantLookup;
  models: Model[];
  report: UsageReport;
}) {
  const { start, end } = monthDates(report.from.slice(0, 7));
  const { organization } = report;
  const byName = (left: TokenSum, right: TokenSum) =>
    assistantName(lookup, left.row.assistantID).localeCompare(
      assistantName(lookup, right.row.assistantID),
    ) ||
    modelLabel(models, left.row.modelID).localeCompare(
      modelLabel(models, right.row.modelID),
    );
  const assistants = sumBy(
    report.rows,
    (row) => `${row.assistantID}/${row.modelID}`,
  ).sort(byName);
  const days = sumBy(report.rows, (row) => row.bucket);
  let assistantRows = <EmptyRow columns={6} />;
  let dayRows = <EmptyRow columns={5} />;
  if (assistants.length > 0) {
    assistantRows = (
      <>
        {assistants.map((sum) => (
          <tr key={sum.key}>
            <td>{assistantName(lookup, sum.row.assistantID)}</td>
            <td>{modelLabel(models, sum.row.modelID)}</td>
            <TokenCells sum={sum} />
          </tr>
        ))}
      </>
    );
    dayRows = (
      <>
        {days.map((sum) => (
          <tr key={sum.key}>
            <td>{utcDay.format(new Date(`${sum.key}T00:00:00Z`))}</td>
            <TokenCells sum={sum} />
          </tr>
        ))}
      </>
    );
  }
  return (
    <>
      <p className="period" aria-label="Month">
        From {start} to {end} (UTC)
      </p>
      <dl className="stat-grid" aria-label="Month total">
        <div className="stat-card">
          <dt>Tokens</dt>
          <dd>
            {count.format(organization.inputTokens + organization.outputTokens)}
          </dd>
        </div>
        <div className="stat-card">
          <dt>Est. cost</dt>
          <dd>{formatEstimate(organization.costUSD)}</dd>
        </div>
      </dl>
      <table className="usage-table" aria-label="Usage per Assistant">
        <thead>
          <tr>
            <th>Assistant</th>
            <th>Model</th>
            <th className="number">Input tokens</th>
            <th className="number">Output tokens</th>
            <th className="number">Total tokens</th>
            <th className="number">Est. cost</th>
          </tr>
        </thead>
        <tbody>{assistantRows}</tbody>
      </table>
      <table className="usage-table" aria-label="Usage per day">
        <thead>
          <tr>
            <th>Day</th>
            <th className="number">Input tokens</th>
            <th className="number">Output tokens</th>
            <th className="number">Total tokens</th>
            <th className="number">Est. cost</th>
          </tr>
        </thead>
        <tbody>{dayRows}</tbody>
      </table>
    </>
  );
}

export function UsageScreen({ api }: { api: ManagementAPI }) {
  const lookup = useAssistantLookup(api);
  const [models, setModels] = useState<Model[]>([]);
  const [month, setMonth] = useState(currentMonth);
  const [months] = useState(recentMonths);
  const [usage, setUsage] = useState<Outcome<Usage>>();
  const [report, setReport] = useState<Outcome<UsageReport>>();
  const epoch = useRefreshEpoch();
  useEffect(() => {
    let live = true;
    void api.readUsage().then((outcome) => {
      if (live) {
        setUsage(outcome);
      }
    });
    return () => {
      live = false;
    };
  }, [api, epoch]);
  useEffect(() => {
    let live = true;
    void api
      .readUsageReport({ ...monthPeriod(month), granularity: "day" })
      .then((outcome) => {
        if (live) {
          setReport(outcome);
        }
      });
    return () => {
      live = false;
    };
  }, [api, month, epoch]);
  useEffect(() => {
    let live = true;
    void api.listModels().then((outcome) => {
      if (live && outcome.kind === "ok") {
        setModels(outcome.value);
      }
    });
    return () => {
      live = false;
    };
  }, [api]);
  return (
    <section className="single-screen" aria-label="Usage">
      <div className="screen-heading">
        <h1>Usage</h1>
        <RefreshButton />
      </div>
      <p className="helper-text">
        Tokens counted by the service. The monthly limit is for this calendar
        month in UTC; remaining tokens also subtract the Turns that run now.
      </p>
      {loaded(usage, "usage", (value) => (
        <MonthLimit usage={value} />
      ))}
      <div className="screen-heading">
        <h2>Usage per day</h2>
        <div className="month-picker">
          <span>Month (UTC)</span>
          <Select
            label="Month (UTC)"
            value={month}
            options={months}
            onChange={(value) => {
              setReport(undefined);
              setMonth(value);
            }}
          />
        </div>
      </div>
      <p className="helper-text">
        Costs are estimates in USD, computed by the service at today&apos;s
        price of the model that answered each call. A cost shows — when a model
        is no longer offered.
      </p>
      {loaded(report, "usage report", (value) => (
        <ReportTables lookup={lookup} models={models} report={value} />
      ))}
    </section>
  );
}
