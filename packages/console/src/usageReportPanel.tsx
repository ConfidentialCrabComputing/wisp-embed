import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { useAssistantLookup } from "./assistantLookup.js";
import type { Model } from "./assistantForm.js";
import type { ManagementAPI, Outcome, UsagePeriod } from "./managementAPI.js";
import { currentMonth } from "./operatorUsageScreen.js";
import { useRefreshEpoch } from "./refresh.js";
import { Select } from "./select.js";
import type { SelectOption } from "./select.js";
import {
  granularityLabels,
  granularityName,
  ReportTables,
} from "./usageReportTables.js";
import { utcMonth } from "./usageSums.js";
import type { Granularity, PeriodRows } from "./usageSums.js";
import { refusalMessage } from "./workspaceMessages.js";

interface PeriodReport {
  key: string;
  outcome: Outcome<PeriodRows>;
}

const pickableMonths = 12;

const pickableYears = 3;

const granularityValues: Granularity[] = ["hour", "day", "week", "month"];

const granularities: SelectOption[] = granularityValues.map((value) => ({
  value,
  label: granularityLabels[value],
}));

export function monthPeriod(month: string): { from: string; to: string } {
  const [year = 0, number = 1] = month.split("-").map(Number);
  return {
    from: `${month}-01`,
    to: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
}

export function reportPeriod(
  granularity: Granularity,
  month: string | undefined,
  year: string | undefined,
): UsagePeriod | undefined {
  if (granularity === "month") {
    if (year === undefined) {
      return undefined;
    }
    return { from: `${year}-01-01`, to: `${year}-12-31`, granularity };
  }
  if (month === undefined) {
    return undefined;
  }
  return { ...monthPeriod(month), granularity };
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

export function yearOptions(latest: string, year: string): SelectOption[] {
  const years: SelectOption[] = [];
  for (let back = 0; back < pickableYears; back += 1) {
    const value = String(Number(latest) - back);
    years.push({ value, label: value });
  }
  if (years.some((option) => option.value === year)) {
    return years;
  }
  return [...years, { value: year, label: year }];
}

export function loaded<T>(
  outcome: Outcome<T> | undefined,
  subject: string,
  show: (value: T) => ReactElement,
  pending?: ReactElement,
): ReactElement {
  if (outcome === undefined && pending !== undefined) {
    return pending;
  }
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

export const limitLabels = ["Monthly limit", "Used this month", "Remaining"];

/*
 * Holds the place of stat cards while their values load, with the same
 * labels and height, so the screen does not jump when the values arrive.
 */
export function PendingStats({
  subject,
  labels,
  className = "stat-grid",
}: {
  subject: string;
  labels: string[];
  className?: string;
}) {
  return (
    <>
      <p className="visually-hidden">Loading {subject}…</p>
      <dl className={className} aria-hidden="true">
        {labels.map((label) => (
          <div className="stat-card" key={label}>
            <dt>{label}</dt>
            <dd className="pending">—</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function PendingReport() {
  return (
    <>
      <p className="period loading">Loading usage report…</p>
      <PendingStats
        subject="report totals"
        labels={["Tokens", "Cached input", "Dictation", "Est. cost"]}
        className="stat-grid period-grid"
      />
      <div className="usage-chart usage-chart-pending" aria-hidden="true" />
    </>
  );
}

function periodKey(subject: string, period: UsagePeriod): string {
  return `${subject} ${period.granularity} ${period.from} ${period.to}`;
}

function reportOf(
  report: PeriodReport | undefined,
  subject: string,
  period: UsagePeriod | undefined,
): Outcome<PeriodRows> | undefined {
  if (period === undefined || report?.key !== periodKey(subject, period)) {
    return undefined;
  }
  return report.outcome;
}

function PeriodPicker({
  granularity,
  month,
  offered,
  year,
  onMonth,
  onYear,
}: {
  granularity: Granularity;
  month: string | undefined;
  offered: string;
  year: string | undefined;
  onMonth: (month: string) => void;
  onYear: (year: string) => void;
}) {
  if (granularity === "month") {
    const latestYear = offered.slice(0, 4);
    return (
      <>
        <span>Year (UTC)</span>
        <Select
          label="Year (UTC)"
          value={year ?? ""}
          options={yearOptions(latestYear, year ?? latestYear)}
          onChange={onYear}
        />
      </>
    );
  }
  return (
    <>
      <span>Month (UTC)</span>
      <Select
        label="Month (UTC)"
        value={month ?? ""}
        options={monthOptions(offered, month ?? offered)}
        onChange={onMonth}
      />
    </>
  );
}

/*
 * Shows the usage report of one subject (the Organization, or a usage
 * group) by hour, day, week or month over a UTC month or year, from the
 * latest month the service reported. A report is shown only for the subject
 * and period it was loaded for, so a late answer never shows under another.
 */
export function UsageReportPanel({
  api,
  latest,
  subject,
  load,
}: {
  api: ManagementAPI;
  latest: string | undefined;
  subject: string;
  load: (period: UsagePeriod) => Promise<Outcome<PeriodRows>>;
}) {
  const lookup = useAssistantLookup(api);
  const [models, setModels] = useState<Model[]>([]);
  const [granularity, setGranularity] = useState<Granularity>("day");
  const [chosenMonth, setChosenMonth] = useState<string>();
  const [report, setReport] = useState<PeriodReport>();
  const epoch = useRefreshEpoch();
  const month = chosenMonth ?? latest;
  const year = month?.slice(0, 4);
  const offered = latest ?? currentMonth();
  const period = reportPeriod(granularity, month, year);
  useEffect(() => {
    if (period === undefined) {
      return;
    }
    let live = true;
    void load(period).then((outcome) => {
      if (live) {
        setReport({ key: periodKey(subject, period), outcome });
      }
    });
    return () => {
      live = false;
    };
  }, [load, subject, period?.granularity, period?.from, period?.to, epoch]);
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
    <>
      <div className="screen-heading">
        <h2>Usage per {granularityName(granularity)}</h2>
        <div className="month-picker">
          <span>Group by</span>
          <Select
            label="Group by"
            value={granularity}
            options={granularities}
            onChange={(value) => {
              const found = granularityValues.find((item) => item === value);
              if (found !== undefined) {
                setGranularity(found);
              }
            }}
          />
          <PeriodPicker
            granularity={granularity}
            month={month}
            offered={offered}
            year={year}
            onMonth={setChosenMonth}
            onYear={(chosen) => {
              if (month !== undefined) {
                setChosenMonth(`${chosen}${month.slice(4)}`);
              }
            }}
          />
        </div>
      </div>
      <p className="helper-text">
        Hours, days and weeks cover a UTC month, and months cover a UTC year. A
        week starts on Monday and can begin before the month. Costs are
        estimates in USD, computed by the service at today&apos;s price of the
        model that answered each call, with cached input at the cached rate.
        Cached input is the part of the input tokens that the model read from
        its cache: it is included in the input and the total tokens. A cost
        shows ≥ when some calls used a model that is no longer offered, and —
        when none of its cost is known. Dictation is counted in seconds and is
        not priced. Each dictation shows under the model that transcribed it,
        so realtime and clip dictation show on separate rows.
      </p>
      {loaded(
        reportOf(report, subject, period),
        "usage report",
        (value) => (
          <ReportTables lookup={lookup} models={models} report={value} />
        ),
        <PendingReport />,
      )}
    </>
  );
}
