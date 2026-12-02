import { useAuth } from "@clerk/react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { AccessRefusal } from "./accessRefusal.js";
import { CreateOrganization } from "./createOrganization.js";
import { LinkInBrowser } from "./linkInBrowser.js";
import { SelfApproval } from "./memberAccess.js";
import type { SignedConnection } from "./signedRequests.js";

export interface AccessBlockedProps {
  refusal: AccessRefusal;
  clerkOrganizationID: string;
  connection: SignedConnection;
  onCheckAgain: () => void;
}

export function AccessBlocked({
  refusal,
  clerkOrganizationID,
  connection,
  onCheckAgain,
}: AccessBlockedProps) {
  const { userId: userID } = useAuth();
  const [creating, setCreating] = useState(false);
  const [createdID, setCreatedID] = useState<string>();
  const member = userID ?? "";
  if (creating) {
    return (
      <CreateOrganization
        connection={connection}
        onClose={() => setCreating(false)}
        onCreated={setCreatedID}
      />
    );
  }
  let title = "Wisp has not approved this Organization yet";
  let body: ReactNode = (
    <p>
      Wisp approves the request made when this Organization was created.
      You have nothing to do. The Console opens once Wisp approves it.
    </p>
  );
  if (refusal === "memberPendingApproval") {
    title = "Your access waits for approval";
    body = (
      <>
        <p>
          The person who holds this Organization's enrollment key approves
          each Member. Ask them to approve you in the Members screen of the
          Console.
        </p>
        <SelfApproval
          connection={connection}
          memberUserID={member}
          onApproved={onCheckAgain}
        />
      </>
    );
  }
  if (refusal === "organizationNotLinked") {
    title = "Link this Organization";
    body = (
      <>
        <p>
          No Wisp Organization uses this Clerk Organization yet. Choose the
          enrollment key file of your Wisp Organization: this links the Clerk
          Organization and approves you as its first Member.
        </p>
        <LinkInBrowser
          connection={connection}
          clerkOrganizationID={clerkOrganizationID}
          memberUserID={member}
          initialOrganizationID={createdID}
          onLinked={onCheckAgain}
        />
        <p>No Wisp Organization yet? Create one first, then link it here.</p>
        <button className="secondary-button" onClick={() => setCreating(true)}>
          Create a Wisp Organization
        </button>
      </>
    );
  }
  return (
    <section className="empty access-state" aria-label={title}>
      <h1>{title}</h1>
      {body}
      <button className="secondary-button" onClick={onCheckAgain}>
        Check again
      </button>
    </section>
  );
}
