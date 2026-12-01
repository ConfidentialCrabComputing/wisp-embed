import { useEffect, useRef, useState } from "react";
import { assistantName, useAssistantLookup } from "./assistantLookup.js";
import type { AssistantLookup } from "./assistantLookup.js";
import { APIKeyCreateForm, NewKeySecret } from "./apiKeyCreateForm.js";
import type {
  APIKey,
  CreatedAPIKey,
  ManagementAPI,
  Outcome,
} from "./managementAPI.js";
import { formatDateTime } from "./formatting.js";
import { refusalMessage } from "./workspaceMessages.js";

export const lastFullAccessKey =
  "This is the last key that reaches every Assistant, so the service keeps it. Create another key that reaches every Assistant first, here or from your backend. Then you can revoke this key.";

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

function sameID(userID: string): string {
  return userID;
}

export interface APIKeysScreenProps {
  api: ManagementAPI;
  created: CreatedAPIKey | undefined;
  onSecret: (created: CreatedAPIKey | undefined) => void;
  memberName?: (userID: string) => string;
}

export function APIKeysScreen({
  api,
  created,
  onSecret,
  memberName = sameID,
}: APIKeysScreenProps) {
  const lookup = useAssistantLookup(api);
  const [creating, setCreating] = useState(false);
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

  function onCreated(key: CreatedAPIKey): void {
    setCreating(false);
    setMessage(undefined);
    onSecret(key);
    void read(api);
  }

  function creator(key: APIKey): string {
    if (key.createdByMember === null) {
      return "Backend";
    }
    return memberName(key.createdByMember);
  }

  function actions(key: APIKey) {
    if (confirming === key.keyID) {
      return (
        <div className="actions">
          <span>Revoke {key.name}?</span>
          <button className="danger-solid" onClick={() => void revoke(key)}>
            Confirm revoke
          </button>
          <button
            className="secondary-button"
            onClick={() => setConfirming(undefined)}
          >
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

  let table = <p className="helper-text">Loading keys…</p>;
  if (keys) {
    table = (
      <div className="table-wrap keys-table">
      <table aria-label="API keys">
        <thead>
          <tr>
            <th>Name</th>
            <th>Reach</th>
            <th>Created by</th>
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
              <td>
                <span className="key-name" title={key.name}>
                  {key.name}
                </span>
              </td>
              <td>{reach(lookup, key)}</td>
              <td>{creator(key)}</td>
              <td>{formatDateTime(key.createdAt)}</td>
              <td>
                {(key.lastUsedAt && formatDateTime(key.lastUsedAt)) || "Never"}
              </td>
              <td>{actions(key)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    );
  } else if (listFailed) {
    table = <p className="helper-text">The keys could not be loaded.</p>;
  }
  return (
    <section className="single-screen" aria-label="API keys">
      <div className="screen-heading">
        <h1>API keys</h1>
        <div className="actions">
          <button className="quiet" onClick={() => void read(api)}>
            Reload list
          </button>
          <button
            className="cta-button"
            disabled={creating || created !== undefined}
            onClick={() => setCreating(true)}
          >
            Create key
          </button>
        </div>
      </div>
      <p className="helper-text">
        Your backend uses a key to sign Session Tokens for your users. The
        Console shows a new key's secret once, right after you create it. You
        can revoke a key here.
      </p>
      {creating && (
        <APIKeyCreateForm
          api={api}
          lookup={lookup}
          onCreated={onCreated}
          onUncertain={() => void read(api)}
          onCancel={() => setCreating(false)}
        />
      )}
      {created && (
        <NewKeySecret created={created} onDone={() => onSecret(undefined)} />
      )}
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
        <p className="helper-text">The list could not be refreshed.</p>
      )}
      {table}
    </section>
  );
}
