import { useEffect, useState } from "react";
import { useConnecting } from "./connectRequest.js";
import { useRefreshEpoch } from "./refresh.js";
import type { Decision } from "./memberDecisionModal.js";
import { Modal } from "./modal.js";
import { SignerFields } from "./signerFields.js";
import { signedFailureMessage } from "./signedMessages.js";
import { decideMember } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

export interface MembersScreenProps {
  connection?: SignedConnection;
}

export interface ApprovedMembers {
  approved: (userID: string | undefined) => boolean | undefined;
  record: (userID: string, decision: Decision) => void;
}

/*
 * Tracks which Members the enrollment key approved. The service list is
 * complete: a Member absent from it waits for approval. Without that list,
 * only the decisions made on this page are known.
 */
export function useApprovedMembers(
  connection: SignedConnection | undefined,
): ApprovedMembers {
  const [listed, setListed] = useState<Set<string>>();
  const [decided, setDecided] = useState<Map<string, boolean>>(new Map());
  const list = connection?.listApprovedMembers;
  const epoch = useRefreshEpoch();
  useEffect(() => {
    if (!list) {
      return;
    }
    void list().then((outcome) => {
      if (outcome.kind === "ok") {
        setListed(new Set(outcome.value));
      }
    });
  }, [list, epoch]);
  return {
    approved: (userID) => {
      if (!userID) {
        return undefined;
      }
      const decision = decided.get(userID);
      if (decision !== undefined) {
        return decision;
      }
      if (!listed) {
        return undefined;
      }
      return listed.has(userID);
    },
    record: (userID, decision) => {
      setDecided((current) => new Map(current).set(userID, decision === "approve"));
    },
  };
}

export function SelfApproval({
  connection,
  memberUserID,
  onApproved,
}: {
  connection: SignedConnection;
  memberUserID: string;
  onApproved: () => void;
}) {
  const connecting = useConnecting();
  const [open, setOpen] = useState(false);
  const [signing, setSigning] = useState<Signing>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function approve(current: Signing): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await decideMember(current, {
      memberUserID,
      decision: "approve",
    });
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setOpen(false);
    onApproved();
  }

  let openLabel = "I hold the enrollment key or a passkey";
  let help =
    "Sign with the enrollment key file or one of its passkeys. This approves you as a Member of this Organization.";
  let keyLabel = "Enrollment key file";
  if (connecting) {
    openLabel = "I have the key file";
    help =
      "Choose the key file of your company. This proves that you may enter.";
    keyLabel = "Your key file, enrollment-key.pem";
  }
  let label = "Approve me";
  if (busy) {
    label = "Signing…";
  }
  return (
    <>
      <button className="secondary-button" onClick={() => setOpen(true)}>
        {openLabel}
      </button>
      {open && (
        <Modal
          title="Approve yourself"
          busy={busy}
          onClose={() => setOpen(false)}
        >
          <section className="modal-section" aria-label="Approve yourself">
            <p className="helper-text">{help}</p>
            <SignerFields
              connection={connection}
              keyLabel={keyLabel}
              passkey="offered"
              plain={connecting !== undefined}
              onSigning={setSigning}
            />
            {failure && (
              <p className="error" role="alert">
                {failure}
              </p>
            )}
            <div className="actions modal-split">
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => setOpen(false)}
              >
                Cancel
              </button>
              <button
                className="cta-button"
                disabled={!signing || busy}
                onClick={() => {
                  if (signing) {
                    void approve(signing);
                  }
                }}
              >
                {label}
              </button>
            </div>
          </section>
        </Modal>
      )}
    </>
  );
}
