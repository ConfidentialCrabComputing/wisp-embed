import { useCallback, useEffect, useState } from "react";
import { Allowance } from "./allowance.js";
import { AssistantBudgetTable } from "./assistantBudgetTable.js";
import { useAssistantLookup } from "./assistantLookup.js";
import { RefreshButton, useRefresh, useRefreshEpoch } from "./refresh.js";
import type {
  ManagementAPI,
  Outcome,
  Usage,
  UsagePeriod,
  WispOrganization,
} from "./managementAPI.js";
import { currentMonth } from "./operatorUsageScreen.js";
import {
  limitLabels,
  loaded,
  PendingStats,
  UsageReportPanel,
} from "./usageReportPanel.js";
import { PolicySection } from "./usageGroupForms.js";
import { GroupUsage } from "./usageGroupView.js";
import { UsageSubjectPicker } from "./usageSubjectPicker.js";
import type { UsageSubject } from "./usageSubjectPicker.js";
import { count, usedPercent } from "./usageSums.js";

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

function OrganizationUsage({ api }: { api: ManagementAPI }) {
  const [usage, setUsage] = useState<Outcome<Usage>>();
  const [serviceMonth, setServiceMonth] = useState<string>();
  const [organization, setOrganization] = useState<Outcome<WispOrganization>>();
  const epoch = useRefreshEpoch();
  const refresh = useRefresh();
  const lookup = useAssistantLookup(api);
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
    void api.readOrganization().then((outcome) => {
      if (live) {
        setOrganization(outcome);
      }
    });
    return () => {
      live = false;
    };
  }, [api, epoch]);
  const known = (organization?.kind === "ok" && organization.value) || undefined;
  const details = (
    <>
      <p className="helper-text">
        Tokens counted by the service. The monthly limit is for this calendar
        month in UTC; remaining tokens also subtract the Turns that run now.
      </p>
      {loaded(
        usage,
        "usage",
        (value) => (
          <>
            <MonthLimit usage={value} />
            <AssistantBudgetTable
              budgets={value.assistantBudgets ?? []}
              unavailable={value.unavailableAssistantBudgets ?? []}
              lookup={lookup}
            />
          </>
        ),
        <>
          <PendingStats subject="usage" labels={limitLabels} />
          <div className="usage-bar" aria-hidden="true" />
        </>,
      )}
      <UsageReportPanel
        api={api}
        lookup={lookup}
        latest={latestMonth(serviceMonth, usage)}
        subject="organization"
        load={load}
      />
    </>
  );
  return (
    <>
      {usage?.kind === "ok" && <Allowance api={api} usage={usage.value} organization={known} onAsked={refresh} />}
      {usage === undefined && <div className="placeholder" data-size="allowance" />}
      {known?.selfService && (
        <details className="fold usage-details">
          <summary>Details for developers</summary>
          {details}
        </details>
      )}
      {organization !== undefined && !known?.selfService && details}
    </>
  );
}

function subjectKey(subject: UsageSubject): string {
  switch (subject.kind) {
    case "organization":
      return "organization";
    case "settings":
      return "settings";
    case "group":
      return `group ${subject.usageGroupID}`;
  }
}

export function UsageScreen({ api }: { api: ManagementAPI }) {
  const [subject, setSubject] = useState<UsageSubject>({
    kind: "organization",
  });
  return (
    <section className="single-screen" aria-label="Usage">
      <div className="screen-heading">
        <h1>Usage</h1>
        <div className="month-picker">
          <span>Show</span>
          <UsageSubjectPicker subject={subject} onChange={setSubject} />
          <RefreshButton />
        </div>
      </div>
      <div className="usage-view" key={subjectKey(subject)}>
        {subject.kind === "organization" && <OrganizationUsage api={api} />}
        {subject.kind === "settings" && <PolicySection api={api} />}
        {subject.kind === "group" && (
          <GroupUsage
            key={subject.usageGroupID}
            api={api}
            usageGroupID={subject.usageGroupID}
          />
        )}
      </div>
    </section>
  );
}
