import { useOrganization, useUser } from "@clerk/react";
import { useState } from "react";
import generalIcon from "./icons/773b2.svg";
import membersIcon from "./icons/1bc39.svg";
import searchIcon from "./icons/86b5f.svg";
import profileIcon from "./icons/b0c6a.svg";
import seatsIcon from "./icons/619c4.svg";
import { formatCount, formatDate } from "./formatting.js";
import { InvitePanel } from "./invitePanel.js";
import { MemberAccessPanel, MemberDecisionButtons, useApprovedMembers } from "./memberAccess.js";
import type { MembersScreenProps } from "./memberAccess.js";
import { OrganizationGeneral } from "./organizationGeneral.js";
import { RowActions } from "./rowActions.js";
import type { Signing } from "./signedRequests.js";

type OrganizationView = "general" | "members";
type MembersTab = "members" | "invitations";

function activePage(active: boolean): "page" | undefined {
  if (active) {
    return "page";
  }
  return undefined;
}

function roleLabel(value: string): string {
  if (value === "org:admin") {
    return "Admin";
  }
  return "Member";
}

export function MembersScreen({ connection }: MembersScreenProps) {
  const organizationState = useOrganization({
    memberships: { pageSize: 100, infinite: true },
    invitations: { pageSize: 100, status: ["pending"] },
  });
  const { organization, membership, memberships, invitations } =
    organizationState;
  const { user } = useUser();
  const [view, setView] = useState<OrganizationView>("general");
  const [tab, setTab] = useState<MembersTab>("members");
  const [query, setQuery] = useState("");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [emails, setEmails] = useState("");
  const [inviteRole, setInviteRole] = useState("org:member");
  const [leaving, setLeaving] = useState(false);
  const [signing, setSigning] = useState<Signing>();
  const approvals = useApprovedMembers(connection);
  const memberRows = memberships?.data || [];
  const invitationRows = invitations?.data || [];
  const filteredMembers = memberRows.filter((entry) => {
    const data = entry.publicUserData;
    const text =
      `${data?.firstName || ""} ${data?.lastName || ""} ${data?.identifier || ""}`.toLowerCase();
    return text.includes(query.toLowerCase());
  });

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
    setTab("invitations");
  }

  let detail = (
    <OrganizationGeneral
      organizationName={organization?.name}
      leaving={leaving}
      onLeavingChange={setLeaving}
      onLeave={() => void membership?.destroy()}
    />
  );
  if (view === "members") {
    detail = (
      <section className="organization-detail members-screen">
        <h1>Members</h1>
        <div className="member-tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === "members"}
            onClick={() => setTab("members")}
          >
            Members{" "}
            <span>
              {formatCount(organization?.membersCount || memberRows.length)}
            </span>
          </button>
          <button
            role="tab"
            aria-selected={tab === "invitations"}
            onClick={() => setTab("invitations")}
          >
            Invitations{" "}
            <span>
              {formatCount(
                organization?.pendingInvitationsCount || invitationRows.length,
              )}
            </span>
          </button>
        </div>
        <div className="members-toolbar">
          <label className="search-field">
            <img src={searchIcon} alt="" />
            <span className="visually-hidden">Search</span>
            <input
              placeholder="Search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button className="dark-button" onClick={() => setInviteOpen(true)}>
            Invite
          </button>
        </div>
        {connection && (
          <MemberAccessPanel connection={connection} onSigning={setSigning} />
        )}
        {inviteOpen && (
          <InvitePanel
            emails={emails}
            onEmailsChange={setEmails}
            role={inviteRole}
            onRoleChange={setInviteRole}
            onCancel={() => setInviteOpen(false)}
            onSend={() => void sendInvitations()}
          />
        )}
        {tab === "members" && !inviteOpen && (
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Joined</th>
                <th>Role</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredMembers.map((entry) => {
                const data = entry.publicUserData;
                const fullName =
                  `${data?.firstName || ""} ${data?.lastName || ""}`.trim() ||
                  data?.identifier ||
                  "Member";
                const currentUser = data?.userId === user?.id;
                return (
                  <tr key={entry.id}>
                    <td>
                      <div className="member-user">
                        <span className="member-avatar">
                          <img src={profileIcon} alt="" />
                        </span>
                        <span>
                          <span className="member-name-row">
                            <strong>{fullName}</strong>
                            {currentUser && <span className="you-tag">You</span>}
                          </span>
                          <small>{data?.identifier}</small>
                        </span>
                      </div>
                    </td>
                    <td>{formatDate(entry.createdAt)}</td>
                    <td>
                      <label className="role-select">
                        <span className="visually-hidden">
                          Role for {fullName}
                        </span>
                        <select
                          value={entry.role}
                          onChange={(event) =>
                            void entry.update({ role: event.target.value })
                          }
                        >
                          <option value="org:member">Member</option>
                          <option value="org:admin">Admin</option>
                        </select>
                      </label>
                    </td>
                    <td>
                      <MemberDecisionButtons
                        signing={signing}
                        userID={data?.userId}
                        name={fullName}
                        approvals={approvals}
                      />
                      <RowActions
                        label={`Actions for ${fullName}`}
                        actionLabel="Remove member"
                        question={`Remove ${fullName} from this Organization?`}
                        failure="The member could not be removed."
                        disabled={currentUser}
                        onConfirm={async () => {
                          await entry.destroy();
                          await memberships?.revalidate?.();
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {(tab === "invitations" || inviteOpen) && (
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Invited</th>
                <th>Role</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {invitationRows.map((entry) => (
                <tr key={entry.id}>
                  <td>{entry.emailAddress}</td>
                  <td>{formatDate(entry.createdAt)}</td>
                  <td>{roleLabel(entry.role)}</td>
                  <td>
                    <RowActions
                      label={`Actions for ${entry.emailAddress}`}
                      actionLabel="Revoke invitation"
                      question={`Revoke the invitation of ${entry.emailAddress}?`}
                      failure="The invitation could not be revoked."
                      onConfirm={async () => {
                        await entry.revoke();
                        await invitations?.revalidate?.();
                      }}
                    />
                  </td>
                </tr>
              ))}
              {invitationRows.length === 0 && (
                <tr>
                  <td colSpan={4} className="empty-cell">
                    No invitations to display
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        )}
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
  return (
    <div className="organization-layout">
      <aside className="organization-nav">
        <div>
          <h1>Organization</h1>
          <p>Manage your organization.</p>
        </div>
        <nav aria-label="Organization">
          <button
            aria-current={activePage(view === "general")}
            onClick={() => setView("general")}
          >
            <img src={generalIcon} alt="" />
            General
          </button>
          <button
            aria-current={activePage(view === "members")}
            onClick={() => setView("members")}
          >
            <img src={membersIcon} alt="" />
            Members
          </button>
        </nav>
        <p>Secured by Clerk</p>
      </aside>
      {detail}
    </div>
  );
}
