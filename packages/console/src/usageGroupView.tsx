import { useCallback, useEffect, useState } from "react";
import { useAssistantLookup } from "./assistantLookup.js";
import type { ManagementAPI, Outcome, UsagePeriod } from "./managementAPI.js";
import { currentMonth } from "./operatorUsageScreen.js";
import { useRefreshEpoch } from "./refresh.js";
import { LimitForm } from "./usageGroupForms.js";
import type { UsageGroup, UsageGroupMonth } from "./usageGroupsAPI.js";
import {
  limitLabels,
  loaded,
  PendingStats,
  UsageReportPanel,
} from "./usageReportPanel.js";
import { count, usedPercent } from "./usageSums.js";

const sourceNotes: Record<UsageGroup["limitSource"], string> = {
  group: "This group has its own limit.",
  default: "This group follows the default limit of the usage group settings.",
  none: "No limit applies to this group, only the Organization's.",
};

function tokens(value: number | null): string {
  if (value === null) {
    return "No limit";
  }
  return `${count.format(value)} tokens`;
}

function GroupLimit({
  api,
  group,
  onSaved,
}: {
  api: ManagementAPI;
  group: UsageGroup;
  onSaved: (month: UsageGroupMonth) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <dl className="stat-grid" aria-label="Usage group limit">
        <div className="stat-card">
          <dt>Monthly limit</dt>
          <dd>{tokens(group.monthlyTokenLimit)}</dd>
        </div>
        <div className="stat-card">
          <dt>Used this month</dt>
          <dd>{count.format(group.usedTokens)} tokens</dd>
        </div>
        <div className="stat-card">
          <dt>Remaining</dt>
          <dd>{tokens(group.remainingTokens)}</dd>
        </div>
      </dl>
      {group.monthlyTokenLimit !== null && (
        <div className="usage-bar" aria-hidden="true">
          <span
            style={{
              width: `${usedPercent(group.usedTokens + group.heldTokens, group.monthlyTokenLimit)}%`,
            }}
          />
        </div>
      )}
      <div className="usage-group-limit-row">
        <p className="helper-text">{sourceNotes[group.limitSource]}</p>
        {!editing && (
          <button
            className="quiet"
            type="button"
            onClick={() => setEditing(true)}
          >
            Change limit
          </button>
        )}
      </div>
      {editing && (
        <LimitForm
          key={`${group.limitSource} ${group.monthlyTokenLimit}`}
          api={api}
          group={group}
          onSaved={(month) => {
            setEditing(false);
            onSaved(month);
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </>
  );
}

/*
 * Shows one usage group like the Organization: its limit for this UTC month
 * with the used, held and remaining tokens, a way to change its own limit,
 * and its usage report. When the group cannot be read, the report still
 * covers the current month.
 */
export function GroupUsage({
  api,
  usageGroupID,
}: {
  api: ManagementAPI;
  usageGroupID: string;
}) {
  const [state, setState] = useState<Outcome<UsageGroupMonth>>();
  const epoch = useRefreshEpoch();
  const lookup = useAssistantLookup(api);
  const load = useCallback(
    (period: UsagePeriod) => api.readUsageGroupReport(usageGroupID, period),
    [api, usageGroupID],
  );
  useEffect(() => {
    let live = true;
    void api.readUsageGroup(usageGroupID).then((outcome) => {
      if (live) {
        setState(outcome);
      }
    });
    return () => {
      live = false;
    };
  }, [api, usageGroupID, epoch]);
  let latest: string | undefined;
  if (state?.kind === "ok") {
    latest = state.value.month;
  } else if (state !== undefined) {
    latest = currentMonth();
  }
  let held = "";
  if (state?.kind === "ok") {
    held = ` Remaining tokens also subtract the ${count.format(state.value.group.heldTokens)} tokens held by the Turns that run now.`;
  }
  return (
    <>
      <p className="helper-text">
        Tokens of this usage group on every Assistant of the Organization, for
        this calendar month in UTC.{held} The service keeps only a keyed hash of
        the ID, so an ID it never saw shows no usage.
      </p>
      {loaded(
        state,
        "usage group",
        (value) => (
          <GroupLimit
            api={api}
            group={value.group}
            onSaved={(month) => setState({ kind: "ok", value: month })}
          />
        ),
        <>
          <PendingStats subject="usage group" labels={limitLabels} />
          <div className="usage-bar" aria-hidden="true" />
          <div className="usage-group-limit-row" />
        </>,
      )}
      <UsageReportPanel
        api={api}
        lookup={lookup}
        latest={latest}
        subject={`group ${usageGroupID}`}
        load={load}
      />
    </>
  );
}
