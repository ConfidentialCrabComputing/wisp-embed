import { useAuth } from "@clerk/react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { AccessRefusal } from "./accessRefusal.js";
import { CopyID } from "./copyID.js";
import { CreateOrganization } from "./createOrganization.js";
import { LinkInBrowser } from "./linkInBrowser.js";
import type { SignedConnection } from "./signedRequests.js";

export function approveMemberCommand(userID: string): string {
  return `npx @usewisp/embed-server approve-member ${userID}`;
}

export function linkConsoleCommand(
  clerkOrganizationID: string,
  userID: string,
): string {
  return `npx @usewisp/embed-server link-console ${clerkOrganizationID} --member ${userID}`;
}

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
  const member = userID ?? "";
  if (creating) {
    return <CreateOrganization connection={connection} onClose={() => setCreating(false)} />;
  }
  let title = "Wisp has not approved this Organization yet";
  let body: ReactNode = (
    <p>
      Wisp approves the request that <code>init</code> sent for this
      Organization. You have nothing to do. The Console opens once Wisp
      approves it.
    </p>
  );
  if (refusal === "memberPendingApproval") {
    title = "Your access waits for approval";
    body = (
      <>
        <p>
          The person who holds this Organization's enrollment key approves
          each Member. Send them this command. They run it on the machine that
          holds the key:
        </p>
        <CopyID value={approveMemberCommand(member)} />
      </>
    );
  }
  if (refusal === "organizationNotLinked") {
    title = "Link this Organization";
    body = (
      <>
        <p>
          No Wisp Organization uses this Clerk Organization yet. Run this
          command on the machine that holds the Organization's enrollment key:
        </p>
        <CopyID value={linkConsoleCommand(clerkOrganizationID, member)} />
        <p>
          It links this Clerk Organization and approves you as its first
          Member. You can also do it here, with the enrollment key file.
        </p>
        <LinkInBrowser
          connection={connection}
          clerkOrganizationID={clerkOrganizationID}
          memberUserID={member}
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
