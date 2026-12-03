import { useState } from "react";
import { ConfirmModal } from "./confirmModal.js";
import { formatDate } from "./formatting.js";
import { MemberUserCell } from "./memberUserCell.js";
import { PopupMenu } from "./popupMenu.js";

export function roleLabel(value: string): string {
  if (value === "org:admin") {
    return "Admin";
  }
  return "Member";
}

export function InvitationRow({
  email,
  role,
  invited,
  onRevoke,
}: {
  email: string;
  role: string;
  invited: Date;
  onRevoke: () => Promise<unknown>;
}) {
  const [revoking, setRevoking] = useState(false);
  return (
    <tr>
      <td>
        <MemberUserCell name="" email={email} currentUser={false} />
      </td>
      <td>
        <span className="access-pill" data-access="invited">
          Invited
        </span>
      </td>
      <td className="member-role-text">{roleLabel(role)}</td>
      <td className="member-joined">Invited {formatDate(invited)}</td>
      <td>
        <PopupMenu label={`Actions for ${email}`}>
          {(close) => (
            <button
              role="menuitem"
              className="popup-menu-danger"
              onClick={() => {
                close();
                setRevoking(true);
              }}
            >
              Revoke invitation
            </button>
          )}
        </PopupMenu>
        {revoking && (
          <ConfirmModal
            title={`Revoke the invitation of ${email}?`}
            text={`${email} can no longer join the Organization with this invitation.`}
            actionLabel="Revoke"
            failure="The invitation could not be revoked."
            onConfirm={onRevoke}
            onClose={() => setRevoking(false)}
          />
        )}
      </td>
    </tr>
  );
}
