import { useState } from "react";
import { Modal } from "./modal.js";
import { signedFailureMessage } from "./signedMessages.js";
import { decideMember } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";
import { SignerFields } from "./signerFields.js";

export type Decision = "approve" | "remove";

const titles: Record<Decision, string> = {
  approve: "Approve",
  remove: "Revoke access of",
};

const actionLabels: Record<Decision, string> = {
  approve: "Approve",
  remove: "Revoke",
};

const styles: Record<Decision, string> = {
  approve: "cta-button",
  remove: "danger-solid",
};

const notes: Record<Decision, string> = {
  approve: "The Member can use the Console once approved.",
  remove: "The Member cannot use the Console after this.",
};

export function MemberDecisionModal({
  connection,
  decision,
  name,
  userID,
  onClose,
  onDecided,
}: {
  connection: SignedConnection;
  decision: Decision;
  name: string;
  userID: string;
  onClose: () => void;
  onDecided: () => void;
}) {
  const [signing, setSigning] = useState<Signing>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function decide(current: Signing): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await decideMember(current, {
      memberUserID: userID,
      decision,
    });
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    onDecided();
  }

  let label = actionLabels[decision];
  if (busy) {
    label = "Signing…";
  }
  return (
    <Modal title={`${titles[decision]} ${name}`} busy={busy} onClose={onClose}>
      <section
        className="modal-section"
        aria-label={`${actionLabels[decision]} a Member`}
      >
        <dl className="link-sheet">
          <div>
            <dt>Member</dt>
            <dd>{name}</dd>
          </div>
          <div>
            <dt>Clerk user ID</dt>
            <dd>
              <code>{userID}</code>
            </dd>
          </div>
        </dl>
        <SignerFields
          connection={connection}
          keyLabel="Enrollment key file"
          passkey="offered"
          onSigning={setSigning}
        />
        <p className="helper-text">{notes[decision]}</p>
        {failure && (
          <p className="error" role="alert">
            {failure}
          </p>
        )}
        <div className="actions modal-split">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className={styles[decision]}
            disabled={!signing || busy}
            onClick={() => {
              if (signing) {
                void decide(signing);
              }
            }}
          >
            {label}
          </button>
        </div>
      </section>
    </Modal>
  );
}
