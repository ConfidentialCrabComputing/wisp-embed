import { useAuth, useOrganization } from "@clerk/react";
import { useState } from "react";
import type { ReactNode } from "react";
import type { AccessRefusal } from "./accessRefusal.js";
import { useConnecting } from "./connectRequest.js";
import { CopyID } from "./copyID.js";
import { CreateOrganization } from "./createOrganization.js";
import { CreatedTimeline } from "./createdTimeline.js";
import type { CreatedOrganization } from "./createdTimeline.js";
import { LinkSteps } from "./linkSteps.js";
import { SelfApproval } from "./memberAccess.js";
import { OrganizationPicker, SignOutButton } from "./organizationPicker.js";
import { PendingTimeline } from "./pendingTimeline.js";
import { SetupState } from "./setupState.js";
import type { SignedConnection } from "./signedRequests.js";

export interface AccessBlockedProps {
  refusal: AccessRefusal;
  clerkOrganizationID: string;
  connection: SignedConnection;
  onCheckAgain: () => void;
  created?: CreatedOrganization;
  startLinking?: boolean;
}

export function AccessBlocked({
  refusal,
  clerkOrganizationID,
  connection,
  onCheckAgain,
  created: createdBefore,
  startLinking = false,
}: AccessBlockedProps) {
  const { userId: userID } = useAuth();
  const { organization } = useOrganization();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState(createdBefore);
  const [linking, setLinking] = useState(startLinking);
  const member = userID ?? "";
  const clerkName = organization?.name ?? "this Organization";
  const connecting = useConnecting();
  let setupTitle = `Set up Wisp for ${clerkName}`;
  let setupHeading = (
    <>
      Set up Wisp for <OrganizationPicker />
    </>
  );
  let keysLead = "Three short steps, then Wisp approves the request.";
  let pendingTitle = setupTitle;
  let pendingHeading = setupHeading;
  let pendingLead = "Almost there: Wisp reviews the Organization.";
  if (connecting) {
    setupTitle = `First, set up ${clerkName} at Wisp`;
    setupHeading = (
      <>
        First, set up <OrganizationPicker /> at Wisp
      </>
    );
    keysLead = `You do this once. Then you connect ${connecting.siteName}.`;
    pendingTitle = `Wisp checks ${clerkName}`;
    pendingHeading = (
      <>
        Wisp checks <OrganizationPicker />
      </>
    );
    pendingLead = "Wisp has your request. If you did not send your contact there the two lines yet, do it now. This page opens by itself.";
  }
  if (creating) {
    return (
      <SetupState
        title={setupTitle}
        heading={setupHeading}
        lead={keysLead}
      >
        <CreateOrganization
          connection={connection}
          fixedName={organization?.name}
          link={async () => ({ clerkOrganizationID, memberUserID: member })}
          onClose={() => setCreating(false)}
          onCreated={(next) => {
            setCreated(next);
            if (next.linked) {
              onCheckAgain();
            }
          }}
        />
      </SetupState>
    );
  }
  if (refusal === "organizationPendingApproval" || created?.linked) {
    return (
      <SetupState
        title={pendingTitle}
        heading={pendingHeading}
        lead={pendingLead}
      >
        <PendingTimeline
          organizationID={created?.organizationID}
          clerkName={clerkName}
          onCheckAgain={onCheckAgain}
        />
      </SetupState>
    );
  }
  const title = "Your access waits for approval";
  let body: ReactNode = undefined;
  if (refusal === "memberPendingApproval" && connecting) {
    body = (
      <>
        <p>
          {clerkName} is at Wisp already, and someone there approves each new
          person. If you have the key file of {clerkName}, approve yourself now.
        </p>
        <SelfApproval
          connection={connection}
          memberUserID={member}
          onApproved={onCheckAgain}
        />
        <p>
          If not, ask the person who set up Wisp to approve you: on the Members
          page of {window.location.host}. They need this ID.
        </p>
        <p className="id-line">
          <CopyID value={member} />
        </p>
      </>
    );
  } else if (refusal === "memberPendingApproval") {
    body = (
      <>
        <p>
          The person who holds this Organization's enrollment key, or one of its
          passkeys, approves each Member. Ask them to approve you in the Members
          screen of the Console, and give them your Clerk user ID.
        </p>
        <p className="id-line">
          Your Clerk user ID <CopyID value={member} />
        </p>
        <SelfApproval
          connection={connection}
          memberUserID={member}
          onApproved={onCheckAgain}
        />
      </>
    );
  }
  if (refusal === "organizationNotLinked" && linking) {
    return (
      <SetupState
        title={setupTitle}
        heading={setupHeading}
        lead="Link the Wisp Organization you already have."
      >
        <LinkSteps
          connection={connection}
          clerkOrganizationID={clerkOrganizationID}
          memberUserID={member}
          onLinked={onCheckAgain}
          onBack={() => setLinking(false)}
        />
      </SetupState>
    );
  }
  if (refusal === "organizationNotLinked" && created) {
    return (
      <SetupState
        title={setupTitle}
        heading={setupHeading}
        lead="One last step: link the Organization you just created."
      >
        <CreatedTimeline
          created={created}
          clerkName={clerkName}
          connection={connection}
          clerkOrganizationID={clerkOrganizationID}
          memberUserID={member}
          onLinked={onCheckAgain}
        />
        <p className="setup-footnote">
          Not this Organization?{" "}
          <button className="text-button" onClick={() => setCreating(true)}>
            Create another
          </button>{" "}
          or{" "}
          <button
            className="text-button"
            onClick={() => {
              setCreated(undefined);
              setLinking(true);
            }}
          >
            link a different one
          </button>
        </p>
      </SetupState>
    );
  }
  if (refusal === "organizationNotLinked" && connecting) {
    return (
      <SetupState
        title={setupTitle}
        heading={setupHeading}
        lead={`${connecting.siteName} will belong to ${clerkName}, the space of your company at Wisp.`}
      >
        <ol className="setup-plan">
          <li>You download two key files. They prove that it is you.</li>
          <li>Wisp checks your company. A person does it, by hand.</li>
          <li>You connect {connecting.siteName}.</li>
        </ol>
        <div className="actions">
          <button className="cta-button" onClick={() => setCreating(true)}>
            Make my key files
          </button>
        </div>
        <p className="setup-footnote">
          Did a developer already set up Wisp for you?{" "}
          <button className="text-button" onClick={() => setLinking(true)}>
            Use their Organization
          </button>{" "}
          or{" "}
          <button className="text-button" onClick={onCheckAgain}>
            check again
          </button>
        </p>
      </SetupState>
    );
  }
  if (refusal === "organizationNotLinked") {
    return (
      <SetupState
        title={setupTitle}
        heading={setupHeading}
        lead="Make its keys, then Wisp approves it."
      >
        <div className="actions">
          <button className="cta-button" onClick={() => setCreating(true)}>
            Continue setup
          </button>
        </div>
        <p className="setup-footnote">
          Already set up Wisp with the CLI?{" "}
          <button className="text-button" onClick={() => setLinking(true)}>
            Link it
          </button>{" "}
          or{" "}
          <button className="text-button" onClick={onCheckAgain}>
            check again
          </button>
        </p>
      </SetupState>
    );
  }
  return (
    <section className="empty access-state" aria-label={title}>
      <h1>{title}</h1>
      {body}
      <button className="secondary-button" onClick={onCheckAgain}>
        Check again
      </button>
      <SignOutButton />
    </section>
  );
}
