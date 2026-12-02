import { useState } from "react";
import { SignerFields } from "./keyFiles.js";
import { signedFailureMessage } from "./signedMessages.js";
import { linkConsole } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

export interface LinkInBrowserProps {
  connection: SignedConnection;
  clerkOrganizationID: string;
  memberUserID: string;
  initialOrganizationID?: string;
  onLinked: () => void;
}

export function LinkInBrowser({
  connection,
  clerkOrganizationID,
  memberUserID,
  initialOrganizationID,
  onLinked,
}: LinkInBrowserProps) {
  const [open, setOpen] = useState(initialOrganizationID !== undefined);
  const [signing, setSigning] = useState<Signing>();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function link(): Promise<void> {
    if (!signing) {
      return;
    }
    setSending(true);
    setFailure(undefined);
    const outcome = await linkConsole(signing, {
      clerkOrganizationID,
      memberUserID,
    });
    setSending(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setSigning(undefined);
    onLinked();
  }

  if (!open) {
    return (
      <button className="secondary-button" onClick={() => setOpen(true)}>
        Link in the browser
      </button>
    );
  }
  let label = "Link and approve me";
  if (sending) {
    label = "Linking…";
  }
  return (
    <div className="key-form onboarding" aria-label="Link in the browser">
      <SignerFields
        connection={connection}
        keyLabel="Enrollment key file"
        passkey="offered"
        initialOrganizationID={initialOrganizationID}
        onSigning={setSigning}
      />
      <dl className="key-facts">
        <dt>Clerk Organization</dt>
        <dd>
          <code>{clerkOrganizationID}</code>
        </dd>
        <dt>First Member (you)</dt>
        <dd>
          <code>{memberUserID}</code>
        </dd>
      </dl>
      <p className="helper-text">
        Link only if both IDs are yours. The link replaces any former link and
        its approved Members.
      </p>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="actions">
        <button
          className="cta-button"
          disabled={!signing || sending}
          onClick={() => void link()}
        >
          {label}
        </button>
        <button
          className="secondary-button"
          disabled={sending}
          onClick={() => {
            setSigning(undefined);
            setOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
