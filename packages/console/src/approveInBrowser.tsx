import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { useState } from "react";
import { formatDateTime } from "./formatting.js";
import { SignerFields } from "./keyFiles.js";
import { OneTimeSecret } from "./keySaving.js";
import {
  approvePendingKey,
  readPendingKey,
  rejectPendingKey,
} from "./signedKeyRequests.js";
import {
  approvalStillPending,
  approvalUnchecked,
  lostApprovedSecret,
  signedFailureMessage,
} from "./signedMessages.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

export interface ApproveInBrowserProps {
  connection: SignedConnection;
  keyID: string;
  onDecided: (message: string) => void;
}

function reachOf(pending: PendingKey): string {
  if (pending.assistantIDs === null) {
    return "Every Assistant (full access)";
  }
  return `These Assistants: ${pending.assistantIDs.join(", ")}`;
}

function PendingKeyFacts({ pending }: { pending: PendingKey }) {
  return (
    <dl className="key-facts">
      <dt>Key ID</dt>
      <dd>
        <code>{pending.keyID}</code>
      </dd>
      <dt>Name</dt>
      <dd>{pending.name}</dd>
      <dt>Reach</dt>
      <dd>{reachOf(pending)}</dd>
      <dt>Requested by (Clerk user ID)</dt>
      <dd>
        <code>{pending.createdByMember ?? "unknown"}</code>
      </dd>
      <dt>Requested</dt>
      <dd>{formatDateTime(pending.createdAt)}</dd>
      <dt>Expires</dt>
      <dd>{formatDateTime(pending.pendingUntil)}</dd>
    </dl>
  );
}

/*
 * Reads a pending key with a signed read, then approves or rejects exactly
 * what was read. An approval may commit although its answer is lost: the key
 * list then tells whether the key is active (its secret is lost) or still
 * pending (it is read again before a new approval).
 */
export function ApproveInBrowser({
  connection,
  keyID,
  onDecided,
}: ApproveInBrowserProps) {
  const [open, setOpen] = useState(false);
  const [signing, setSigning] = useState<Signing>();
  const [pending, setPending] = useState<PendingKey>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [secret, setSecret] = useState<string>();

  function close(): void {
    setSigning(undefined);
    setPending(undefined);
    setSecret(undefined);
    setFailure(undefined);
    setOpen(false);
  }

  async function read(): Promise<void> {
    if (!signing) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const outcome = await readPendingKey(signing, keyID);
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setPending(outcome.value);
  }

  async function afterLostApproval(current: Signing): Promise<void> {
    setPending(undefined);
    const listed = await connection.listAPIKeys?.();
    let state: string | undefined;
    if (listed?.kind === "ok") {
      state = listed.value.find((key) => key.keyID === keyID)?.state;
    }
    if (state === "active") {
      setBusy(false);
      close();
      onDecided(lostApprovedSecret);
      return;
    }
    if (state !== "pending") {
      setBusy(false);
      setFailure(approvalUnchecked);
      return;
    }
    const reread = await readPendingKey(current, keyID);
    setBusy(false);
    if (reread.kind !== "ok") {
      setFailure(signedFailureMessage(reread));
      return;
    }
    setPending(reread.value);
    setFailure(approvalStillPending);
  }

  async function decide(
    current: Signing,
    shown: PendingKey,
    decision: "approve" | "reject",
  ): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    if (decision === "reject") {
      const outcome = await rejectPendingKey(current, shown);
      setBusy(false);
      if (outcome.kind !== "ok") {
        setFailure(signedFailureMessage(outcome));
        return;
      }
      close();
      onDecided(`The request for ${shown.name} is rejected.`);
      return;
    }
    const outcome = await approvePendingKey(current, shown);
    if (outcome.kind === "unknown") {
      await afterLostApproval(current);
      return;
    }
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setSigning(undefined);
    setPending(undefined);
    setSecret(outcome.value.key);
  }

  if (secret) {
    return (
      <OneTimeSecret
        intro="The key is active. Copy it now into your backend's secret store: it is not shown again."
        secret={secret}
        onDone={() => {
          close();
          onDecided("The key is active.");
        }}
      />
    );
  }
  if (!open) {
    return (
      <div className="actions">
        <span>Or, with the enrollment key file, approve here.</span>
        <button className="secondary-button" onClick={() => setOpen(true)}>
          Approve in the browser
        </button>
      </div>
    );
  }
  return (
    <div className="key-form onboarding" aria-label="Approve in the browser">
      {!pending && (
        <p className="helper-text">
          The secret then shows once in this browser, not on your machine.
        </p>
      )}
      {!pending && (
        <SignerFields
          connection={connection}
          keyLabel="Enrollment key file"
          onSigning={setSigning}
        />
      )}
      {pending && <PendingKeyFacts pending={pending} />}
      {pending && (
        <p className="helper-text">
          These facts come from the service. Approve only if you know who
          requested the key.
        </p>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="actions">
        {!pending && (
          <button
            className="cta-button"
            disabled={!signing || busy}
            onClick={() => void read()}
          >
            Read the request
          </button>
        )}
        {pending && signing && (
          <>
            <button
              className="cta-button"
              disabled={busy}
              onClick={() => void decide(signing, pending, "approve")}
            >
              Approve
            </button>
            <button
              className="danger-solid"
              disabled={busy}
              onClick={() => void decide(signing, pending, "reject")}
            >
              Reject
            </button>
          </>
        )}
        <button className="secondary-button" disabled={busy} onClick={close}>
          Cancel
        </button>
      </div>
    </div>
  );
}
