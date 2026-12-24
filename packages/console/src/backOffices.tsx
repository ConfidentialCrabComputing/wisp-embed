import { useEffect, useState } from "react";
import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import type { Assistant } from "./assistantForm.js";
import { ConfirmModal } from "./confirmModal.js";
import { formatDateTime } from "./formatting.js";
import { hostOf } from "./connectRequest.js";
import type { ManagementAPI } from "./managementAPI.js";
import { useOnRefresh, useRefresh } from "./refresh.js";
import "./connect.css";

function lastUse(key: BackOfficeKey): string {
  if (key.lastUsedAt) {
    return formatDateTime(key.lastUsedAt);
  }
  return "Never";
}

/** The sites of a back office, from the Assistant it signs its staff in to. */
function sitesOf(key: BackOfficeKey, assistants: Assistant[]): string {
  const assistant = assistants.find((entry) => entry.assistantID === key.assistantID);
  return assistant?.document.allowedOrigins.map(hostOf).join(", ") ?? "";
}

function fullNameOf(key: BackOfficeKey, sites: string): string {
  if (!sites || key.name.includes(sites)) {
    return key.name;
  }
  return `${key.name} · ${sites}`;
}

/** The back offices that sign their own staff in, each with a key that a Member can revoke. Hidden while there is none. */
export function BackOffices({ api }: { api: ManagementAPI }) {
  const [keys, setKeys] = useState<BackOfficeKey[]>([]);
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [asking, setAsking] = useState<BackOfficeKey>();
  const refresh = useRefresh();
  const read = async () => {
    const [outcome, listed] = await Promise.all([api.listBackOfficeKeys(), api.listAssistants()]);
    if (listed.kind === "ok") {
      setAssistants(listed.value);
    }
    if (outcome.kind === "ok") {
      setKeys(outcome.value);
    }
  };
  const nameOf = (key: BackOfficeKey) => fullNameOf(key, sitesOf(key, assistants));
  useEffect(() => void read(), [api]);
  useOnRefresh(() => void read());
  if (keys.length === 0) {
    return null;
  }
  return (
    <section className="single-screen back-offices" aria-label="Connected back offices">
      <h2>Connected back offices</h2>
      <p className="helper-text">Each one signs its own staff in to one Assistant. It cannot manage this Organization.</p>
      <table className="office-table">
        <thead>
          <tr>
            <th>Back office</th>
            <th>Connected</th>
            <th>Last sign-in</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.keyID}>
              <td>{nameOf(key)}</td>
              <td data-label="Connected">{formatDateTime(key.createdAt)}</td>
              <td data-label="Last sign-in">{lastUse(key)}</td>
              <td>
                <button type="button" className="danger-text" aria-label={`Revoke ${nameOf(key)}`} onClick={() => setAsking(key)}>
                  Revoke
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {asking && (
        <ConfirmModal
          title={`Revoke ${nameOf(asking)}?`}
          text="Its staff can no longer open their Assistant. Someone who has it open keeps it for 15 minutes at most. The Assistant on the site goes on."
          actionLabel="Revoke"
          failure="The key was not revoked. Try again."
          onConfirm={async () => {
            const outcome = await api.revokeBackOfficeKey(asking.keyID);
            if (outcome.kind !== "ok") {
              throw new Error("not revoked");
            }
            refresh();
            await read();
          }}
          onClose={() => setAsking(undefined)}
        />
      )}
    </section>
  );
}
