import { useClerk, useOrganizationList, useUser } from "@clerk/react";
import { useState } from "react";

export const openedInvitationLink = new URLSearchParams(
  window.location.search,
).has("__clerk_ticket");

export function InvitationNotices({
  openedLink = openedInvitationLink,
}: {
  openedLink?: boolean;
}) {
  const { userInvitations, setActive } = useOrganizationList({
    userInvitations: { status: "pending" },
  });
  const { user } = useUser();
  const clerk = useClerk();
  const [linkNotice, setLinkNotice] = useState(openedLink);
  const [joining, setJoining] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const pending = userInvitations.data || [];

  async function join(invitation: (typeof pending)[number]): Promise<void> {
    setJoining(invitation.id);
    setFailure(undefined);
    try {
      await invitation.accept();
      await userInvitations.revalidate?.();
      if (setActive) {
        await setActive({ organization: invitation.publicOrganizationData.id });
      }
    } catch {
      setFailure(
        `The invitation to ${invitation.publicOrganizationData.name} could not be accepted. Try again.`,
      );
    }
    setJoining(undefined);
  }

  if (pending.length === 0 && !linkNotice) {
    return null;
  }
  return (
    <section className="invitation-notices" aria-label="Invitations">
      {linkNotice && (
        <div className="invitation-link-notice" role="status">
          <p>
            You opened an invitation link while signed in as{" "}
            <strong>{user?.primaryEmailAddress?.emailAddress}</strong>. If the
            invitation is for another account, sign out: the link then opens
            with that account.
          </p>
          <div className="actions">
            <button
              className="cta-button"
              onClick={() =>
                void clerk.signOut({ redirectUrl: window.location.href })
              }
            >
              Sign out
            </button>
            <button className="quiet" onClick={() => setLinkNotice(false)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {pending.map((invitation) => (
        <div key={invitation.id} className="invitation-row">
          <span>
            Invitation to{" "}
            <strong>{invitation.publicOrganizationData.name}</strong>
          </span>
          <button
            className="cta-button"
            disabled={joining !== undefined}
            onClick={() => void join(invitation)}
          >
            Join
          </button>
        </div>
      ))}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
