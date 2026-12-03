import { LinkInBrowser } from "./linkInBrowser.js";
import type { SignedConnection } from "./signedRequests.js";

export interface CreatedOrganization {
  organizationID: string;
  name: string;
}

/*
 * What is left after an Organization is created in this browser: it is
 * created, it waits to be linked to the Clerk Organization with its
 * enrollment key, then Wisp approves it. The link works while it waits.
 */
export function CreatedTimeline({
  created,
  clerkName,
  connection,
  clerkOrganizationID,
  memberUserID,
  onLinked,
}: {
  created: CreatedOrganization;
  clerkName: string;
  connection: SignedConnection;
  clerkOrganizationID: string;
  memberUserID: string;
  onLinked: () => void;
}) {
  return (
    <div className="setup-wizard">
      <ol className="created-timeline">
        <li data-state="done">
          <span className="timeline-node" aria-hidden="true" />
          <div>
            <h2>{created.name} created</h2>
            <code>{created.organizationID}</code>
          </div>
        </li>
        <li data-state="current">
          <span className="timeline-node" aria-hidden="true" />
          <div>
            <h2>Link it to {clerkName}</h2>
            <p className="helper-text">
              Sign with enrollment-key.pem. You become its first Member.
            </p>
            <LinkInBrowser
              connection={connection}
              clerkOrganizationID={clerkOrganizationID}
              memberUserID={memberUserID}
              initialOrganizationID={created.organizationID}
              onLinked={onLinked}
            />
          </div>
        </li>
        <li data-state="next">
          <span className="timeline-node" aria-hidden="true" />
          <div>
            <h2>Wisp approves it</h2>
            <p className="helper-text">
              Wisp compares the fingerprint you sent. The Console opens after.
            </p>
          </div>
        </li>
      </ol>
    </div>
  );
}
