import { useEffect, useRef, useState } from "react";
import { useAssistantLookup } from "./assistantLookup.js";
import { APIKeyCreateForm, KeyRequestSent } from "./apiKeyCreateForm.js";
import {
  afterUncertainRemoval,
  keyReach,
  keyState,
  removalFailure,
  removed,
} from "./apiKeyMessages.js";
import type {
  APIKey,
  ManagementAPI,
  Outcome,
  RequestedAPIKey,
} from "./managementAPI.js";
import { formatDateTime } from "./formatting.js";
import type { SignedConnection } from "./signedRequests.js";
import { refusalMessage } from "./workspaceMessages.js";

type KeyRead = Outcome<APIKey[]> | { kind: "superseded" };

function sameID(userID: string): string {
  return userID;
}

export interface APIKeysScreenProps {
  api: ManagementAPI;
  memberName?: (userID: string) => string;
  connection?: SignedConnection;
}

export function APIKeysScreen({
  api,
  memberName = sameID,
  connection,
}: APIKeysScreenProps) {
  const lookup = useAssistantLookup(api);
  const [creating, setCreating] = useState(false);
  const [requested, setRequested] = useState<RequestedAPIKey>();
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
        setMessage(afterUncertainRemoval(pending, outcome));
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
      setMessage(removalFailure(key, outcome));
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
      setMessage(removed(key));
      return;
    }
    setMessage(afterUncertainRemoval(key, listed));
    if (listed.kind !== "ok") {
      unresolved.current = key;
    }
  }

  function onRequested(key: RequestedAPIKey): void {
    setCreating(false);
    setMessage(undefined);
    setRequested(key);
    void read(api);
  }

  function creator(key: APIKey): string {
    if (key.createdByMember === null) {
      return "Backend";
    }
    return memberName(key.createdByMember);
  }

  function showApproval(key: APIKey): void {
    if (key.pendingUntil) {
      setRequested({ ...key, state: "pending", pendingUntil: key.pendingUntil });
    }
  }

  function actions(key: APIKey) {
    if (key.state === "pending") {
      let label = "Cancel request";
      if (revoking === key.keyID) {
        label = "Cancelling…";
      }
      return (
        <div className="actions">
          <button
            className="quiet"
            aria-label={`Approve command for ${key.name}`}
            onClick={() => showApproval(key)}
          >
            Approve command
          </button>
          <button
            className="quiet"
            aria-label={`Cancel request ${key.name}`}
            disabled={revoking !== undefined}
            onClick={() => void revoke(key)}
          >
            {label}
          </button>
        </div>
      );
    }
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
            <th>State</th>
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
              <td>{keyReach(lookup, key)}</td>
              <td>{keyState(key)}</td>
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
            disabled={creating || requested !== undefined}
            onClick={() => setCreating(true)}
          >
            Request key
          </button>
        </div>
      </div>
      <p className="helper-text">
        Your backend uses a key to sign Session Tokens for your users. You
        request a key here, and the holder of the Organization's enrollment key
        approves it, with the CLI on their own machine or here in the browser.
        With the CLI, the secret goes only to that machine. In the browser,
        this page shows it once. You can revoke a key or cancel a request here.
      </p>
      {creating && (
        <APIKeyCreateForm
          api={api}
          lookup={lookup}
          onRequested={onRequested}
          onUncertain={() => void read(api)}
          onCancel={() => setCreating(false)}
        />
      )}
      {requested && (
        <KeyRequestSent
          requested={requested}
          connection={connection}
          onDone={() => setRequested(undefined)}
          onDecided={() => void read(api)}
        />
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
