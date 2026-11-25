import { useEffect, useRef, useState } from "react";
import { assistantName, useAssistantLookup } from "./assistantLookup.js";
import type { AssistantLookup } from "./assistantLookup.js";
import type { APIKey, ManagementAPI, Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export const lastFullAccessKey =
  "This is the last key that reaches every Assistant, so the service keeps it. The Organization's backend must first create another key that reaches every Assistant. Then you can revoke this key.";

type KeyRead = Outcome<APIKey[]> | { kind: "superseded" };

function reach(lookup: AssistantLookup, key: APIKey): string {
  if (key.assistantIDs === null) {
    return "All Assistants";
  }
  return key.assistantIDs
    .map((assistantID) => assistantName(lookup, assistantID))
    .join(", ");
}

function revocationFailure(outcome: Outcome<void>): string {
  if (outcome.kind === "refused" && outcome.error === "lastFullAccessKey") {
    return lastFullAccessKey;
  }
  if (outcome.kind === "refused") {
    return refusalMessage(outcome);
  }
  return "The service did not revoke the key.";
}

function afterUncertainRevocation(key: APIKey, listed: Outcome<APIKey[]>): string {
  if (listed.kind !== "ok") {
    return `We could not confirm whether ${key.name} was revoked, and the list could not be reloaded. Select Reload list to check.`;
  }
  if (listed.value.some((entry) => entry.keyID === key.keyID)) {
    return `We could not confirm the revocation of ${key.name}. The key is still in the list: revoke it again if you want to remove it.`;
  }
  return `Revoked ${key.name}.`;
}

export function APIKeysScreen({ api }: { api: ManagementAPI }) {
  const lookup = useAssistantLookup(api);
  const [keys, setKeys] = useState<APIKey[]>();
  const [listFailed, setListFailed] = useState(false);
  const [message, setMessage] = useState<string>();
  const [listRefusal, setListRefusal] = useState<string>();
  const [confirming, setConfirming] = useState<string>();
  const [revoking, setRevoking] = useState<string>();
  const live = useRef<ManagementAPI>(undefined);
  const reads = useRef(0);
  const unresolved = useRef<APIKey>(undefined);

  useEffect(() => {
    live.current = api;
    void read(api);
    return () => {
      live.current = undefined;
    };
  }, [api]);

  async function read(target: ManagementAPI): Promise<KeyRead> {
    reads.current += 1;
    const request = reads.current;
    const outcome = await target.listAPIKeys();
    if (live.current !== target || reads.current !== request) {
      return { kind: "superseded" };
    }
    setListFailed(outcome.kind !== "ok");
    if (outcome.kind === "ok") {
      setKeys(outcome.value);
      setListRefusal(undefined);
      const pending = unresolved.current;
      unresolved.current = undefined;
      if (pending) {
        setMessage(afterUncertainRevocation(pending, outcome));
      }
    }
    if (outcome.kind === "refused") {
      setListRefusal(refusalMessage(outcome));
    }
    return outcome;
  }

  async function revoke(key: APIKey): Promise<void> {
    const target = live.current;
    if (!target || revoking) {
      return;
    }
    setConfirming(undefined);
    unresolved.current = undefined;
    setRevoking(key.keyID);
    setMessage(undefined);
    const outcome = await target.revokeAPIKey(key.keyID);
    if (live.current !== target) {
      return;
    }
    const gone =
      outcome.kind === "ok" ||
      (outcome.kind === "refused" && outcome.error === "apiKeyNotFound");
    if (!gone && outcome.kind !== "unknown") {
      setRevoking(undefined);
      setMessage(revocationFailure(outcome));
      return;
    }
    let listed = await read(target);
    while (listed.kind === "superseded" && live.current === target) {
      listed = await read(target);
    }
    if (listed.kind === "superseded") {
      return;
    }
    setRevoking(undefined);
    if (gone) {
      setMessage(`Revoked ${key.name}.`);
      return;
    }
    setMessage(afterUncertainRevocation(key, listed));
    if (listed.kind !== "ok") {
      unresolved.current = key;
    }
  }

  function actions(key: APIKey) {
    if (confirming === key.keyID) {
      return (
        <div className="actions">
          <span>Revoke {key.name}?</span>
          <button className="danger" onClick={() => void revoke(key)}>
            Confirm revoke
          </button>
          <button className="quiet" onClick={() => setConfirming(undefined)}>
            Cancel
          </button>
        </div>
      );
    }
    let label = "Revoke";
    if (revoking === key.keyID) {
      label = "Revoking…";
    }
    return (
      <button
        className="quiet"
        aria-label={`Revoke ${key.name}`}
        disabled={revoking !== undefined}
        onClick={() => setConfirming(key.keyID)}
      >
        {label}
      </button>
    );
  }

  let table = <p className="muted">Loading keys…</p>;
  if (keys) {
    table = (
      <table aria-label="API keys">
        <thead>
          <tr>
            <th>Name</th>
            <th>Reach</th>
            <th>Created</th>
            <th>Last used</th>
            <th>
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.keyID}>
              <td>{key.name}</td>
              <td>{reach(lookup, key)}</td>
              <td>{new Date(key.createdAt).toLocaleString()}</td>
              <td>
                {(key.lastUsedAt &&
                  new Date(key.lastUsedAt).toLocaleString()) ||
                  "Never"}
              </td>
              <td>{actions(key)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  } else if (listFailed) {
    table = <p className="muted">The keys could not be loaded.</p>;
  }
  return (
    <section className="screen" aria-label="API keys">
      <div className="editor-heading">
        <h1>API keys</h1>
        <button className="quiet" onClick={() => void read(api)}>
          Reload list
        </button>
      </div>
      <p className="muted">
        The Organization's backend gets its first key by enrollment and creates
        the other keys. The Console cannot create a key and never shows a
        secret. You can revoke a key here.
      </p>
      {message && (
        <p className="message" role="status">
          {message}
        </p>
      )}
      {listRefusal && (
        <p className="error" role="alert">
          {listRefusal}
        </p>
      )}
      {listFailed && keys && (
        <p className="muted">The list could not be refreshed.</p>
      )}
      {table}
    </section>
  );
}
