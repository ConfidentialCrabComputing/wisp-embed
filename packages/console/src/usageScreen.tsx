import { useEffect, useState } from "react";
import { assistantName, useAssistantLookup } from "./assistantLookup.js";
import type { AssistantLookup } from "./assistantLookup.js";
import type { ManagementAPI, Outcome, Usage } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

const count = new Intl.NumberFormat("en");

const utcDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "long",
  year: "numeric",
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

function UsageTables({
  lookup,
  usage,
}: {
  lookup: AssistantLookup;
  usage: Usage;
}) {
  const { start, end } = monthDates(usage.month);
  const { organization } = usage;
  let rows = (
    <tr>
      <td colSpan={4} className="empty-cell">
        No usage this month.
      </td>
    </tr>
  );
  if (usage.assistants.length > 0) {
    rows = (
      <>
        {usage.assistants.map((entry) => (
          <tr key={entry.assistantID}>
            <td>{assistantName(lookup, entry.assistantID)}</td>
            <td className="number">{count.format(entry.inputTokens)}</td>
            <td className="number">{count.format(entry.outputTokens)}</td>
            <td className="number">
              {count.format(entry.inputTokens + entry.outputTokens)}
            </td>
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
      <dl className="stat-grid" aria-label="Organization limit">
        <div className="stat-card">
          <dt>Monthly limit</dt>
          <dd>{count.format(organization.monthlyTokenLimit)} tokens</dd>
        </div>
        <div className="stat-card">
          <dt>Used</dt>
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
      <table className="usage-table" aria-label="Usage per Assistant">
        <thead>
          <tr>
            <th>Assistant</th>
            <th className="number">Input tokens</th>
            <th className="number">Output tokens</th>
            <th className="number">Total tokens</th>
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </>
  );
}

export function UsageScreen({ api }: { api: ManagementAPI }) {
  const lookup = useAssistantLookup(api);
  const [usage, setUsage] = useState<Outcome<Usage>>();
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
  }, [api]);
  let content = <p className="helper-text loading">Loading usage…</p>;
  if (usage?.kind === "ok") {
    content = <UsageTables lookup={lookup} usage={usage.value} />;
  } else if (usage?.kind === "refused") {
    content = (
      <p className="error" role="alert">
        {refusalMessage(usage)}
      </p>
    );
  } else if (usage) {
    content = (
      <p className="error" role="alert">
        The usage could not be loaded.
      </p>
    );
  }
  return (
    <section className="single-screen" aria-label="Usage">
      <div className="screen-heading">
        <h1>Usage this month</h1>
      </div>
      <p className="helper-text">
        Tokens counted by the service for this calendar month in UTC. Remaining
        tokens also subtract the Turns that run now.
      </p>
      {content}
    </section>
  );
}
