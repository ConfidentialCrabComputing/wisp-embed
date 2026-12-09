import { useCallback, useEffect, useState } from "react";
import { RefreshButton, useRefreshEpoch } from "./refresh.js";
import type {
  ManagementAPI,
  Outcome,
  Usage,
  UsagePeriod,
} from "./managementAPI.js";
import { currentMonth } from "./operatorUsageScreen.js";
import { loaded, UsageReportPanel } from "./usageReportPanel.js";
import { count } from "./usageSums.js";

export function usedPercent(used: number, limit: number): number {
  if (limit <= 0) {
    return 0;
  }
  return Math.min(100, (used / limit) * 100);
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


export function UsageScreen({ api }: { api: ManagementAPI }) {
  const [usage, setUsage] = useState<Outcome<Usage>>();
  const [serviceMonth, setServiceMonth] = useState<string>();
  const epoch = useRefreshEpoch();
  const load = useCallback(
    (period: UsagePeriod) => api.readUsageReport(period),
    [api],
  );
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
      <UsageReportPanel
        api={api}
        latest={latestMonth(serviceMonth, usage)}
        subject="organization"
        load={load}
      />
    </section>
  );
}
