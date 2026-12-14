import { useOrganization, useUser } from "@clerk/react";
import { useState } from "react";
import { RefreshButton, useOnRefresh } from "./refresh.js";
import seatsIcon from "./icons/619c4.svg";
import { formatCount } from "./formatting.js";
import { InvitePanel } from "./invitePanel.js";
import { useApprovedMembers } from "./memberAccess.js";
import type { MembersScreenProps } from "./memberAccess.js";
import { MemberRow } from "./memberRow.js";
import { InvitationRow } from "./invitationRow.js";
import { Modal } from "./modal.js";

function plural(count: number, one: string, other: string): string {
  if (new Intl.PluralRules("en").select(count) === "one") {
    return `${formatCount(count)} ${one}`;
  }
  return `${formatCount(count)} ${other}`;
}

const manageMembers = "org:sys_memberships:manage";

/*
 * Clerk lets only a holder of the Manage members permission invite, remove,
 * change a role or read the invitations. The Member role does not hold it,
 * so these controls are shown to Admins only.
 */
export function MembersScreen({ connection }: MembersScreenProps) {
  const { membership } = useOrganization();
  const canManage = membership?.permissions.includes(manageMembers) ?? false;
  let invitationsQuery: { pageSize: number; status: ["pending"] } | undefined;
  if (canManage) {
    invitationsQuery = { pageSize: 100, status: ["pending"] };
  }
  const organizationState = useOrganization({
    memberships: { pageSize: 100, infinite: true },
    invitations: invitationsQuery,
  });
  const { organization, memberships, invitations } = organizationState;
  const { user } = useUser();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [emails, setEmails] = useState("");
  const [inviteRole, setInviteRole] = useState("org:member");
  const approvals = useApprovedMembers(connection);
  const memberRows = memberships?.data || [];
  const invitationRows = invitations?.data || [];
  const memberCount = organization?.membersCount || memberRows.length;
  const invitedCount =
    organization?.pendingInvitationsCount || invitationRows.length;
  useOnRefresh(() => {
    void memberships?.revalidate?.();
    void invitations?.revalidate?.();
  });
  let countText = plural(memberCount, "Member", "Members");
  if (invitedCount > 0) {
    countText += ` · ${formatCount(invitedCount)} invited`;
  }

  async function sendInvitations(): Promise<void> {
    if (!organization) {
      return;
    }
    const emailAddresses = emails.split(/[\s,]+/).filter(Boolean);
    if (emailAddresses.length === 0) {
      return;
    }
    await organization.inviteMembers({ emailAddresses, role: inviteRole });
    if (invitations?.revalidate) {
      await invitations.revalidate();
    }
    setEmails("");
    setInviteOpen(false);
  }

  return (
    <section className="single-screen members-screen" aria-label="Members">
      <div className="screen-heading">
        <div className="members-title">
          <h1>Members</h1>
          <span className="members-count">{countText}</span>
        </div>
        <div className="actions">
          <RefreshButton />
          {canManage && (
            <button className="dark-button" onClick={() => setInviteOpen(true)}>
              Invite
            </button>
          )}
        </div>
      </div>
      {connection && (
        <p className="helper-text">
          The service lets in only the Members that the enrollment key or one of
          its passkeys approved. A Member who joins the Clerk Organization waits
          until then.
        </p>
      )}
      {inviteOpen && (
        <Modal title="Invite Members" onClose={() => setInviteOpen(false)}>
          <InvitePanel
            emails={emails}
            onEmailsChange={setEmails}
            role={inviteRole}
            onRoleChange={setInviteRole}
            onCancel={() => setInviteOpen(false)}
            onSend={() => void sendInvitations()}
          />
        </Modal>
      )}
      <table className="members-table">
        <thead>
          <tr>
            <th>Member</th>
            <th>Access</th>
            <th>Role</th>
            <th>Joined</th>
            <th>
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {memberRows.map((entry) => {
            const data = entry.publicUserData;
            const name =
              `${data?.firstName || ""} ${data?.lastName || ""}`.trim();
            return (
              <MemberRow
                key={entry.id}
                member={{
                  userID: data?.userId,
                  name,
                  email: data?.identifier || "",
                  role: entry.role,
                  joined: entry.createdAt,
                  currentUser: data?.userId === user?.id,
                }}
                connection={connection}
                approvals={approvals}
                canManage={canManage}
                onRoleChange={(role) =>
                  void entry
                    .update({ role })
                    .finally(() => memberships?.revalidate?.())
                }
                onRemove={async () => {
                  await entry.destroy();
                  await memberships?.revalidate?.();
                }}
              />
            );
          })}
          {invitationRows.map((entry) => (
            <InvitationRow
              key={entry.id}
              email={entry.emailAddress}
              role={entry.role}
              invited={entry.createdAt}
              onRevoke={async () => {
                await entry.revoke();
                await invitations?.revalidate?.();
              }}
            />
          ))}
          {memberRows.length === 0 && invitationRows.length === 0 && (
            <tr>
              <td colSpan={5} className="empty-cell">
                No Members to display
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {memberships?.hasNextPage && (
        <button
          type="button"
          className="outline-button"
          onClick={() => memberships.fetchNext()}
        >
          Load more members
        </button>
      )}
      <p className="seats">
        <img src={seatsIcon} alt="" />
        {formatCount(organization?.membersCount || memberRows.length)} of{" "}
        {formatCount(organization?.maxAllowedMemberships || 0)} seats used
      </p>
    </section>
  );
}
