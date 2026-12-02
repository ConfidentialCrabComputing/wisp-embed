import { useEffect, useState } from "react";
import { SignerFields } from "./keyFiles.js";
import { signedFailureMessage } from "./signedMessages.js";
import { decideMember } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

type Decision = "approve" | "remove";

export interface MembersScreenProps {
  connection?: SignedConnection;
}

const confirmStyles: Record<Decision, string> = {
  approve: "cta-button",
  remove: "danger-solid",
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
        The service lets in only the Members that the enrollment key or one of
        its passkeys approved. A Member who joins the Clerk Organization waits
        until then.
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
            passkey="offered"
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
  useEffect(() => {
    if (!list) {
      return;
    }
    void list().then((outcome) => {
      if (outcome.kind === "ok") {
        setListed(new Set(outcome.value));
      }
    });
  }, [list]);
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

function accessLabel(approved: boolean | undefined): string | undefined {
  if (approved === true) {
    return "Approved";
  }
  if (approved === false) {
    return "Waits for approval";
  }
  return undefined;
}

export function MemberDecisionButtons({
  signing,
  userID,
  name,
  approvals,
}: {
  signing: Signing | undefined;
  userID: string | undefined;
  name: string;
  approvals: ApprovedMembers;
}) {
  const [confirming, setConfirming] = useState<Decision>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const approved = approvals.approved(userID);
  const label = accessLabel(approved);

  if (!userID) {
    return null;
  }
  if (!signing) {
    if (!label) {
      return null;
    }
    return <span className="member-access-state">{label}</span>;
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
    approvals.record(memberUserID, decision);
  }

  if (confirming) {
    return (
      <div className="member-decision">
        <span>
          {questions[confirming]} {name} (<code>{userID}</code>)?
        </span>
        <button
          className={confirmStyles[confirming]}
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
      {label && <span role="status">{label}</span>}
      {approved !== true && (
        <button
          className="quiet"
          aria-label={`Approve ${name}`}
          onClick={() => setConfirming("approve")}
        >
          Approve
        </button>
      )}
      {approved !== false && (
        <button
          className="quiet"
          aria-label={`Remove access of ${name}`}
          onClick={() => setConfirming("remove")}
        >
          Remove
        </button>
      )}
      {failure && (
        <span className="error" role="alert">
          {failure}
        </span>
      )}
    </div>
  );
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
  const [open, setOpen] = useState(false);
  const [signing, setSigning] = useState<Signing>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function approve(): Promise<void> {
    if (!signing) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    const outcome = await decideMember(signing, { memberUserID, decision: "approve" });
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    onApproved();
  }

  if (!open) {
    return (
      <button className="secondary-button" onClick={() => setOpen(true)}>
        I hold the enrollment key or a passkey
      </button>
    );
  }
  return (
    <div className="member-access">
      <SignerFields
        connection={connection}
        keyLabel="Enrollment key file"
        passkey="offered"
        onSigning={setSigning}
      />
      <button
        className="cta-button"
        disabled={!signing || busy}
        onClick={() => void approve()}
      >
        Approve me
      </button>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
