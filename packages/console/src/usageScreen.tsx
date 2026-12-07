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
import { formatCost, formatEstimate } from "./usageCost.js";
import { refusalMessage } from "./workspaceMessages.js";

type ReportRow = UsageReport["rows"][number];

interface TokenSum {
  key: string;
  row: ReportRow;
  inputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
  tokenRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

interface MonthTotal {
  tokens: number;
  dictatedSeconds: number;
  tokenRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

interface MonthReport {
  month: string;
  outcome: Outcome<UsageReport>;
}

const count = new Intl.NumberFormat("en");

const seconds = new Intl.NumberFormat("en", {
  style: "unit",
  unit: "second",
  unitDisplay: "short",
  maximumFractionDigits: 1,
});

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

function monthOption(month: string, back = 0): SelectOption {
  const [year = 0, number = 1] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year, number - 1 - back, 1));
  return {
    value: start.toISOString().slice(0, 7),
    label: utcMonth.format(start),
  };
}

export function recentMonths(latest: string): SelectOption[] {
  const months: SelectOption[] = [];
  for (let back = 0; back < pickableMonths; back += 1) {
    months.push(monthOption(latest, back));
  }
  return months;
}

export function monthOptions(latest: string, month: string): SelectOption[] {
  const months = recentMonths(latest);
  if (months.some((option) => option.value === month)) {
    return months;
  }
  return [...months, monthOption(month)];
}

function tokenRecordsOf(row: ReportRow): number {
  if (row.inputTokens + row.outputTokens === 0) {
    return 0;
  }
  return row.records;
}

function monthTotal(rows: ReportRow[]): MonthTotal {
  const total = {
    tokens: 0,
    dictatedSeconds: 0,
    tokenRecords: 0,
    unpricedRecords: 0,
    costUSD: 0,
  };
  for (const row of rows) {
    total.tokens += row.inputTokens + row.outputTokens;
    total.dictatedSeconds += row.dictatedSeconds;
    total.tokenRecords += tokenRecordsOf(row);
    total.unpricedRecords += row.unpricedRecords;
    total.costUSD += row.costUSD;
  }
  return total;
}

function sumBy(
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
        outputTokens: row.outputTokens,
        dictatedSeconds: row.dictatedSeconds,
        tokenRecords: tokenRecordsOf(row),
        unpricedRecords: row.unpricedRecords,
        costUSD: row.costUSD,
      });
      continue;
    }
    sum.inputTokens += row.inputTokens;
    sum.outputTokens += row.outputTokens;
    sum.dictatedSeconds += row.dictatedSeconds;
    sum.tokenRecords += tokenRecordsOf(row);
    sum.unpricedRecords += row.unpricedRecords;
    sum.costUSD += row.costUSD;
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

function costCell(sum: TokenSum): string {
  if (sum.inputTokens + sum.outputTokens === 0 && sum.dictatedSeconds > 0) {
    return "Not priced";
  }
  return formatCost(sum);
}

function rowName(lookup: AssistantLookup, assistantID: string): string {
  const name = assistantName(lookup, assistantID);
  if (lookup.kind === "loaded" && !lookup.names.has(assistantID)) {
    return `${name} ${assistantID.slice(0, 8)}`;
  }
  return name;
}

function TokenCells({ sum }: { sum: TokenSum }) {
  return (
    <>
      <td className="number">{count.format(sum.inputTokens)}</td>
      <td className="number">{count.format(sum.outputTokens)}</td>
      <td className="number">
        {count.format(sum.inputTokens + sum.outputTokens)}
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
  const total = monthTotal(report.rows);
  const byName = (left: TokenSum, right: TokenSum) =>
    rowName(lookup, left.row.assistantID).localeCompare(
      rowName(lookup, right.row.assistantID),
    ) ||
    modelLabel(models, left.row.modelID).localeCompare(
      modelLabel(models, right.row.modelID),
    );
  const assistants = sumBy(
    report.rows,
    (row) => `${row.assistantID}/${row.modelID}`,
  ).sort(byName);
  const days = sumBy(report.rows, (row) => row.bucket);
  let assistantRows = <EmptyRow columns={7} />;
  let dayRows = <EmptyRow columns={6} />;
  if (assistants.length > 0) {
    assistantRows = (
      <>
        {assistants.map((sum) => (
          <tr key={sum.key}>
            <td>{rowName(lookup, sum.row.assistantID)}</td>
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
          <dd>{count.format(total.tokens)}</dd>
        </div>
        <div className="stat-card">
          <dt>Dictation</dt>
          <dd>{seconds.format(total.dictatedSeconds)}</dd>
        </div>
        <div className="stat-card">
          <dt>Est. cost</dt>
          <dd>{formatEstimate(total)}</dd>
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
            <th className="number">Dictation</th>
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
            <th className="number">Dictation</th>
            <th className="number">Est. cost</th>
          </tr>
        </thead>
        <tbody>{dayRows}</tbody>
      </table>
    </>
  );
}

function latestMonth(
  serviceMonth: string | undefined,
  usage: Outcome<Usage> | undefined,
): string | undefined {
  if (serviceMonth !== undefined) {
    return serviceMonth;
  }
  if (usage === undefined) {
    return undefined;
  }
  return currentMonth();
}

function reportOf(
  report: MonthReport | undefined,
  month: string | undefined,
): Outcome<UsageReport> | undefined {
  if (report === undefined || report.month !== month) {
    return undefined;
  }
  return report.outcome;
}

export function UsageScreen({ api }: { api: ManagementAPI }) {
  const lookup = useAssistantLookup(api);
  const [models, setModels] = useState<Model[]>([]);
  const [chosen, setChosen] = useState<string>();
  const [usage, setUsage] = useState<Outcome<Usage>>();
  const [serviceMonth, setServiceMonth] = useState<string>();
  const [report, setReport] = useState<MonthReport>();
  const epoch = useRefreshEpoch();
  const latest = latestMonth(serviceMonth, usage);
  const month = chosen ?? latest;
  const offered = latest ?? currentMonth();
  useEffect(() => {
    let live = true;
    void api.readUsage().then((outcome) => {
      if (!live) {
        return;
      }
      setUsage(outcome);
      if (outcome.kind === "ok") {
        setServiceMonth(outcome.value.month);
      }
    });
    return () => {
      live = false;
    };
  }, [api, epoch]);
  useEffect(() => {
    if (month === undefined) {
      return;
    }
    let live = true;
    void api
      .readUsageReport({ ...monthPeriod(month), granularity: "day" })
      .then((outcome) => {
        if (live) {
          setReport({ month, outcome });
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
            value={month ?? ""}
            options={monthOptions(offered, month ?? offered)}
            onChange={setChosen}
          />
        </div>
      </div>
      <p className="helper-text">
        Costs are estimates in USD, computed by the service at today&apos;s
        price of the model that answered each call. A cost shows ≥ when some
        calls used a model that is no longer offered, and — when none of its
        cost is known. Dictation is counted in seconds and is not priced.
      </p>
      {loaded(reportOf(report, month), "usage report", (value) => (
        <ReportTables lookup={lookup} models={models} report={value} />
      ))}
    </section>
  );
}
