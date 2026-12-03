import { useEffect, useRef, useState } from "react";
import type { EnrollmentSigner } from "./enrollmentKeys.js";
import { formatDateTime } from "./formatting.js";
import { KeyFileInput, validOrganizationID } from "./keyFiles.js";
import type { RequestedAPIKey } from "./managementAPI.js";
import { MethodTiles } from "./methodTiles.js";
import type { SignMethod } from "./methodTiles.js";
import { passkeySigner, passkeysSupported } from "./passkeyBrowser.js";
import type { PasskeySigner } from "./passkeyBrowser.js";
import { HiddenSecret } from "./requestSentSheet.js";
import { approvePendingKey, rejectPendingKey } from "./signedKeyRequests.js";
import {
  approvalStillPending,
  approvalUnchecked,
  lostApprovedSecret,
  signedFailureMessage,
} from "./signedMessages.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

const unreadOrganization =
  "The Organization could not be read. Close this and try again.";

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
  const offered = passkeysSupported();
  const dialog = useRef<HTMLDivElement>(null);
  const [organizationID, setOrganizationID] = useState<string>();
  const [method, setMethod] = useState<SignMethod>("keyFile");
  const [keySigner, setKeySigner] = useState<EnrollmentSigner>();
  const [passkey] = useState(passkeySigner);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [secret, setSecret] = useState<string>();
  let signer: EnrollmentSigner | PasskeySigner | undefined = keySigner;
  if (method === "passkey") {
    signer = passkey;
  }

  useEffect(() => {
    dialog.current?.focus();
    let live = true;
    const read = connection.readOrganization?.() ?? Promise.resolve(undefined);
    void read.then((outcome) => {
      if (!live) {
        return;
      }
      if (!outcome) {
        setFailure(unreadOrganization);
        return;
      }
      const readID =
        outcome.kind === "ok" &&
        validOrganizationID(outcome.value.organizationID);
      if (!readID) {
        setFailure(
          "The Organization could not be read. Close this and try again.",
        );
        return;
      }
      setOrganizationID(readID);
      if (offered && outcome.kind === "ok" && outcome.value.hasPasskeys) {
        setMethod("passkey");
      }
    });
    return () => {
      live = false;
    };
  }, [connection, offered]);

  function close(): void {
    if (!busy) {
      onClose();
    }
  }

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

  async function decide(decision: "approve" | "reject"): Promise<void> {
    if (!organizationID || !signer) {
      return;
    }
    const signing: Signing = { connection, signer, organizationID };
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
      const outcome = await rejectPendingKey(signing, pending);
      setBusy(false);
      if (outcome.kind !== "ok") {
        setFailure(signedFailureMessage(outcome));
        return;
      }
      onSettled(`The request for ${apiKey.name} is rejected.`);
      return;
    }
    const outcome = await approvePendingKey(signing, pending);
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
  const ready = organizationID !== undefined && signer !== undefined && !busy;
  return (
    <div className="dialog-scrim" onClick={close}>
      <div
        ref={dialog}
        className="approve-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`Approve the key ${apiKey.name}`}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            close();
          }
        }}
      >
        <div className="approve-dialog-head">
          <h2>Approve the key “{apiKey.name}”</h2>
          <button className="text-button" disabled={busy} onClick={close}>
            Close
          </button>
        </div>
        {secret && (
          <section className="approve-dialog-body" aria-label="Key approved">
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
              <HiddenSecret value={secret} onReveal={() => undefined} />
            </div>
            <div className="actions">
              <button className="cta-button" onClick={onClose}>
                Done
              </button>
            </div>
          </section>
        )}
        {!secret && (
          <section className="approve-dialog-body" aria-label="Key request">
            <KeyFacts apiKey={apiKey} reach={reach} requestedBy={requestedBy} />
            {offered && <span className="approve-label">Sign with</span>}
            {offered && <MethodTiles
                method={method}
                onChange={(next) => {
                  setKeySigner(undefined);
                  setMethod(next);
                }}
              />}
            <div className="approve-detail">
              {method === "keyFile" && (
                <KeyFileInput
                  label="Enrollment key file"
                  onSigner={setKeySigner}
                />
              )}
              {method === "passkey" && (
                <p className="helper-text">
                  Your browser asks for one of the Organization&apos;s passkeys
                  when you approve or reject.
                </p>
              )}
            </div>
            <p className="helper-text">
              Approve only if you know who requested this key. The secret shows
              once, here.
            </p>
            {failure && (
              <p className="error" role="alert">
                {failure}
              </p>
            )}
            <div className="actions approve-actions">
              <button
                className="danger-solid"
                disabled={!ready}
                onClick={() => void decide("reject")}
              >
                Reject
              </button>
              <button
                className="cta-button"
                disabled={!ready}
                onClick={() => void decide("approve")}
              >
                {approveLabel}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
