import { useState } from "react";
import { formatDateTime } from "./formatting.js";
import type { RequestedAPIKey } from "./managementAPI.js";
import { Modal } from "./modal.js";
import { HiddenSecret } from "./requestSentSheet.js";
import { approvePendingKey, rejectPendingKey } from "./signedKeyRequests.js";
import {
  approvalStillPending,
  approvalUnchecked,
  lostApprovedSecret,
  signedFailureMessage,
} from "./signedMessages.js";
import type { SignedConnection, Signing } from "./signedRequests.js";
import { SignerFields } from "./signerFields.js";

export interface ApproveKeyDialogProps {
  connection: SignedConnection;
  apiKey: RequestedAPIKey;
  reach: string;
  requestedBy: string;
  onClose: () => void;
  onReload: () => void;
  onSettled: (message: string) => void;
}

function KeyFacts({
  apiKey,
  reach,
  requestedBy,
}: {
  apiKey: RequestedAPIKey;
  reach: string;
  requestedBy: string;
}) {
  return (
    <dl className="link-sheet">
      <div>
        <dt>Name</dt>
        <dd>{apiKey.name}</dd>
      </div>
      <div>
        <dt>Reach</dt>
        <dd>{reach}</dd>
      </div>
      <div>
        <dt>Requested by</dt>
        <dd>{requestedBy}</dd>
      </div>
      <div>
        <dt>Requested</dt>
        <dd>{formatDateTime(apiKey.createdAt)}</dd>
      </div>
      <div>
        <dt>Key ID</dt>
        <dd>
          <code>{apiKey.keyID}</code>
        </dd>
      </div>
    </dl>
  );
}

/*
 * Approves or rejects a requested key in one view. The decision is signed
 * directly over the key's name and reach as listed: the service refuses it
 * when the request changed. When an approval's answer is lost, the key list
 * tells whether the key is active (its secret is lost) or still pending.
 */
export function ApproveKeyDialog({
  connection,
  apiKey,
  reach,
  requestedBy,
  onClose,
  onReload,
  onSettled,
}: ApproveKeyDialogProps) {
  const [signing, setSigning] = useState<Signing>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [secret, setSecret] = useState<string>();
  const [revealed, setRevealed] = useState(false);

  async function afterLostApproval(): Promise<void> {
    const listed = await connection.listAPIKeys?.();
    setBusy(false);
    let state: string | undefined;
    if (listed?.kind === "ok") {
      state = listed.value.find((key) => key.keyID === apiKey.keyID)?.state;
    }
    if (state === "active") {
      onSettled(lostApprovedSecret);
      return;
    }
    if (state === "pending") {
      setFailure(approvalStillPending);
      return;
    }
    setFailure(approvalUnchecked);
  }

  async function decide(
    current: Signing,
    decision: "approve" | "reject",
  ): Promise<void> {
    const pending = {
      keyID: apiKey.keyID,
      name: apiKey.name,
      assistantIDs: apiKey.assistantIDs,
      createdByMember: apiKey.createdByMember,
      createdAt: apiKey.createdAt,
      pendingUntil: apiKey.pendingUntil,
    };
    setBusy(true);
    setFailure(undefined);
    if (decision === "reject") {
      const outcome = await rejectPendingKey(current, pending);
      setBusy(false);
      if (outcome.kind !== "ok") {
        setFailure(signedFailureMessage(outcome));
        return;
      }
      onSettled(`The request for ${apiKey.name} is rejected.`);
      return;
    }
    const outcome = await approvePendingKey(current, pending);
    if (outcome.kind === "unknown") {
      await afterLostApproval();
      return;
    }
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setSecret(outcome.value.key);
    onReload();
  }

  let approveLabel = "Approve";
  if (busy) {
    approveLabel = "Signing…";
  }
  const ready = signing !== undefined && !busy;
  return (
    <Modal
      title={`Approve the key “${apiKey.name}”`}
      busy={busy || secret !== undefined}
      onClose={onClose}
    >
      {secret && (
        <section className="modal-section" aria-label="Key approved">
          <h3>Key approved</h3>
          <div className="secret-panel">
            <div className="secret-panel-head">
              <strong>Secret of {apiKey.name}</strong>
              <span>Shown once</span>
            </div>
            <p>
              Give it to the backend that requested it, through its secret
              store.
            </p>
            <HiddenSecret value={secret} onReveal={() => setRevealed(true)} />
          </div>
          <div className="actions">
            <button
              className="cta-button"
              disabled={!revealed}
              onClick={onClose}
            >
              Done
            </button>
          </div>
        </section>
      )}
      {!secret && (
        <section className="modal-section" aria-label="Key request">
          <KeyFacts apiKey={apiKey} reach={reach} requestedBy={requestedBy} />
          <SignerFields
            connection={connection}
            keyLabel="Enrollment key file"
            passkey="offered"
            onSigning={setSigning}
          />
          <p className="helper-text">
            Approve only if you know who requested this key. The secret shows
            once, here.
          </p>
          {failure && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
          <div className="actions modal-split">
            <button
              className="danger-solid"
              disabled={!ready}
              onClick={() => {
                if (signing) {
                  void decide(signing, "reject");
                }
              }}
            >
              Reject
            </button>
            <button
              className="cta-button"
              disabled={!ready}
              onClick={() => {
                if (signing) {
                  void decide(signing, "approve");
                }
              }}
            >
              {approveLabel}
            </button>
          </div>
        </section>
      )}
    </Modal>
  );
}
