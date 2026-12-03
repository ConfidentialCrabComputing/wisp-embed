import { useState } from "react";
import { SignerFields } from "./signerFields.js";
import { signedFailureMessage } from "./signedMessages.js";
import { linkConsole } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

export interface LinkInBrowserProps {
  connection: SignedConnection;
  clerkOrganizationID: string;
  memberUserID: string;
  organizationID: string;
  preferPasskey?: boolean;
  onLinked: () => void;
}

export function LinkInBrowser({
  connection,
  clerkOrganizationID,
  memberUserID,
  organizationID,
  preferPasskey = false,
  onLinked,
}: LinkInBrowserProps) {
  let passkey: "offered" | "preferred" = "offered";
  if (preferPasskey) {
    passkey = "preferred";
  }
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

  let label = "Link and approve me";
  if (sending) {
    label = "Linking…";
  }
  return (
    <div className="link-form" aria-label="Link in the browser">
      <SignerFields
        connection={connection}
        keyLabel="Enrollment key file"
        fixedOrganizationID={organizationID}
        passkey={passkey}
        onSigning={setSigning}
      />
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
      </div>
    </div>
  );
}
