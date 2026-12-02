import { useEffect, useState } from "react";
import { SignerFields } from "./keyFiles.js";
import { signedFailureMessage } from "./signedMessages.js";
import { decideMember } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

type Decision = "approve" | "remove";

export interface MembersScreenProps {
  connection?: SignedConnection;
}

const done: Record<Decision, string> = {
  approve: "Approved",
  remove: "Removed",
};

const questions: Record<Decision, string> = {
  approve: "Approve",
  remove: "Remove the access of",
};

export function MemberAccessPanel({
  connection,
  onSigning,
}: {
  connection: SignedConnection;
  onSigning: (signing: Signing | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => () => onSigning(undefined), []);
  return (
    <div className="member-access">
      <p className="helper-text">
        The service lets in only the Members that the enrollment key approved. A
        Member who joins the Clerk Organization waits until then.
      </p>
      {!open && (
        <button className="secondary-button" onClick={() => setOpen(true)}>
          Approve or remove Members in the browser
        </button>
      )}
      {open && (
        <>
          <SignerFields
            connection={connection}
            keyLabel="Enrollment key file"
            onSigning={onSigning}
          />
          <button
            className="secondary-button"
            onClick={() => {
              onSigning(undefined);
              setOpen(false);
            }}
          >
            Close
          </button>
        </>
      )}
    </div>
  );
}

export function MemberDecisionButtons({
  signing,
  userID,
  name,
}: {
  signing: Signing | undefined;
  userID: string | undefined;
  name: string;
}) {
  const [confirming, setConfirming] = useState<Decision>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string>();
  const [failure, setFailure] = useState<string>();

  if (!signing || !userID) {
    return null;
  }

  async function decide(
    current: Signing,
    memberUserID: string,
    decision: Decision,
  ): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await decideMember(current, { memberUserID, decision });
    setBusy(false);
    setConfirming(undefined);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setResult(done[decision]);
  }

  if (confirming) {
    return (
      <div className="member-decision">
        <span>
          {questions[confirming]} {name} (<code>{userID}</code>)?
        </span>
        <button
          className="danger-solid"
          disabled={busy}
          onClick={() => void decide(signing, userID, confirming)}
        >
          Confirm
        </button>
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => setConfirming(undefined)}
        >
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="member-decision">
      <button
        className="quiet"
        aria-label={`Approve ${name}`}
        onClick={() => setConfirming("approve")}
      >
        Approve
      </button>
      <button
        className="quiet"
        aria-label={`Remove access of ${name}`}
        onClick={() => setConfirming("remove")}
      >
        Remove
      </button>
      {result && <span role="status">{result}</span>}
      {failure && (
        <span className="error" role="alert">
          {failure}
        </span>
      )}
    </div>
  );
}
