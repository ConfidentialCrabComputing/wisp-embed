import { useCallback, useEffect, useState } from "react";
import { Field } from "./formField.js";
import type { ManagementAPI, Outcome, UsagePeriod } from "./managementAPI.js";
import { currentMonth } from "./operatorUsageScreen.js";
import { RefreshButton, useRefreshEpoch } from "./refresh.js";
import { LimitForm, PolicySection } from "./usageGroupForms.js";
import type { UsageGroup, UsageGroupMonth } from "./usageGroupsAPI.js";
import { loaded, UsageReportPanel } from "./usageReportPanel.js";
import { usedPercent } from "./usageScreen.js";
import { count } from "./usageSums.js";

const sourceNotes: Record<UsageGroup["limitSource"], string> = {
  group: "This group has its own limit.",
  default: "This group follows the Organization's default limit.",
  none: "No limit applies to this group, only the Organization's.",
};

function tokens(value: number | null): string {
  if (value === null) {
    return "No limit";
  }
  return `${count.format(value)} tokens`;
}

function GroupLimit({ group }: { group: UsageGroup }) {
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
      <p className="helper-text">
        {sourceNotes[group.limitSource]} Remaining tokens also subtract the{" "}
        {count.format(group.heldTokens)} tokens held by the Turns that run now.
      </p>
    </>
  );
}

function GroupDetail({
  api,
  usageGroupID,
  policyVersion,
}: {
  api: ManagementAPI;
  usageGroupID: string;
  policyVersion: number;
}) {
  const [state, setState] = useState<Outcome<UsageGroupMonth>>();
  const epoch = useRefreshEpoch();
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
  }, [api, usageGroupID, epoch, policyVersion]);
  let latest: string | undefined;
  if (state?.kind === "ok") {
    latest = state.value.month;
  } else if (state !== undefined) {
    latest = currentMonth();
  }
  return (
    <div className="usage-group-detail">
      {loaded(state, "usage group", (value) => (
        <>
          <GroupLimit group={value.group} />
          <LimitForm
            key={`${value.group.limitSource} ${value.group.monthlyTokenLimit}`}
            api={api}
            group={value.group}
            onSaved={(month) => setState({ kind: "ok", value: month })}
          />
        </>
      ))}
      <UsageReportPanel
        api={api}
        latest={latest}
        subject={`group ${usageGroupID}`}
        load={load}
      />
    </div>
  );
}

function GroupLookup({
  api,
  policyVersion,
}: {
  api: ManagementAPI;
  policyVersion: number;
}) {
  const [text, setText] = useState("");
  const [usageGroupID, setUsageGroupID] = useState<string>();
  return (
    <section className="usage-group-section">
      <h2>One group</h2>
      <p className="helper-text">
        Write the exact ID your backend gives the group in each Session Token,
        such as the ID of an account in your product. The service keeps only a
        keyed hash of it, so it cannot list the groups.
      </p>
      <form
        className="usage-group-form"
        aria-label="Look up a usage group"
        onSubmit={(event) => {
          event.preventDefault();
          if (text !== "") {
            setUsageGroupID(text);
          }
        }}
      >
        <Field label="Usage group ID" error={undefined}>
          <input
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </Field>
        <div className="actions">
          <button
            className="secondary-button"
            type="submit"
            disabled={text === ""}
          >
            Look up
          </button>
        </div>
      </form>
      {usageGroupID !== undefined && (
        <GroupDetail
          key={usageGroupID}
          api={api}
          usageGroupID={usageGroupID}
          policyVersion={policyVersion}
        />
      )}
    </section>
  );
}

export function UsageGroupsScreen({ api }: { api: ManagementAPI }) {
  const [policyVersion, setPolicyVersion] = useState(0);
  return (
    <section className="single-screen" aria-label="Usage groups">
      <div className="screen-heading">
        <h1>Usage groups</h1>
        <RefreshButton />
      </div>
      <p className="helper-text">
        A usage group gathers the End Users of one account of your product. Its
        tokens count on every Assistant of the Organization. Every approved
        Member can change these limits.
      </p>
      <PolicySection
        api={api}
        onSaved={() => setPolicyVersion((version) => version + 1)}
      />
      <GroupLookup api={api} policyVersion={policyVersion} />
    </section>
  );
}
