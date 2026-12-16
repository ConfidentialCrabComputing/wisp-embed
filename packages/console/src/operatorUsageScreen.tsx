import { useEffect, useState } from "react";
import { formatCount } from "./formatting.js";
import type { Outcome } from "./managementAPI.js";
import type {
  OperatorAPI,
  OperatorOrganization,
  OperatorUsage,
  OperatorUsageRow,
} from "./operatorAPI.js";
import { operatorRefusal } from "./operatorMessages.js";

export function currentMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

function organizationName(
  organizations: OperatorOrganization[],
  organizationID: string,
): string {
  const found = organizations.find(
    (entry) => entry.organizationID === organizationID,
  );
  return found?.name ?? organizationID;
}

function dictation(seconds: number): string {
  return `${formatCount(seconds)} s`;
}

function records(row: OperatorUsageRow): string {
  if (row.estimatedRecords > 0) {
    return `${formatCount(row.records)} (${formatCount(row.estimatedRecords)} estimated)`;
  }
  return formatCount(row.records);
}

function UsageRows({
  usage,
  organizations,
}: {
  usage: OperatorUsage;
  organizations: OperatorOrganization[];
}) {
  if (usage.rows.length === 0) {
    return (
      <tr>
        <td colSpan={8} className="empty-cell">
          No usage in this month.
        </td>
      </tr>
    );
  }
  return (
    <>
      {usage.rows.map((row) => (
        <tr key={`${row.organizationID}/${row.assistantID}/${row.modelID}`}>
          <td>{organizationName(organizations, row.organizationID)}</td>
          <td>
            <code>{row.assistantID}</code>
          </td>
          <td>{row.modelID}</td>
          <td className="number">{formatCount(row.inputTokens)}</td>
          <td className="number">{formatCount(row.cachedInputTokens)}</td>
          <td className="number">{formatCount(row.outputTokens)}</td>
          <td className="number">{dictation(row.dictatedSeconds)}</td>
          <td className="number">{records(row)}</td>
        </tr>
      ))}
    </>
  );
}

export function OperatorUsageScreen({ api }: { api: OperatorAPI }) {
  const [month, setMonth] = useState(currentMonth);
  const [usage, setUsage] = useState<Outcome<OperatorUsage>>();
  const [organizations, setOrganizations] = useState<OperatorOrganization[]>(
    [],
  );
  const [namesMissing, setNamesMissing] = useState(false);
  useEffect(() => {
    let live = true;
    void api.listOrganizations().then((outcome) => {
      if (!live) {
        return;
      }
      setNamesMissing(outcome.kind !== "ok");
      if (outcome.kind === "ok") {
        setOrganizations(outcome.value);
      }
    });
    return () => {
      live = false;
    };
  }, [api]);
  useEffect(() => {
    let live = true;
    setUsage(undefined);
    void api.readUsage(month).then((outcome) => {
      if (live) {
        setUsage(outcome);
      }
    });
    return () => {
      live = false;
    };
  }, [api, month]);
  let content = <p className="helper-text loading">Loading usage…</p>;
  if (usage?.kind === "ok") {
    content = (
      <div className="table-wrap operator-table">
        <table className="usage-table" aria-label="Usage per Organization">
          <thead>
            <tr>
              <th>Organization</th>
              <th>Assistant</th>
              <th>Model</th>
              <th className="number">Input tokens</th>
              <th className="number">Cached input</th>
              <th className="number">Output tokens</th>
              <th className="number">Dictation</th>
              <th className="number">Records</th>
            </tr>
          </thead>
          <tbody>
            <UsageRows usage={usage.value} organizations={organizations} />
          </tbody>
        </table>
      </div>
    );
  } else if (usage?.kind === "refused") {
    content = (
      <p className="error" role="alert">
        {operatorRefusal(usage)}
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
    <section className="single-screen" aria-label="Operator usage">
      <div className="screen-heading">
        <h1>Usage of every Organization</h1>
        <label className="month-picker">
          <span>Month (UTC)</span>
          <input
            type="month"
            value={month}
            onChange={(event) => {
              if (event.target.value) {
                setMonth(event.target.value);
              }
            }}
          />
        </label>
      </div>
      <p className="helper-text">
        Tokens and dictation counted by the service per Organization, Assistant
        and model. A record is one model call, one clip dictation, or the part
        of a realtime dictation in one clock hour; an estimated record is a
        call that ended without a usage report, whose tokens the service
        estimated.
      </p>
      {namesMissing && (
        <p className="error" role="alert">
          The Organization names could not be loaded, so the table shows
          Organization IDs. Open the page again to retry.
        </p>
      )}
      {content}
    </section>
  );
}
