import { useState } from "react";
import { useCopy } from "./clipboard.js";
import { formatDate } from "./formatting.js";
import type { ApprovedMembers } from "./memberAccess.js";
import { roleLabel } from "./invitationRow.js";
import { MemberDecisionModal } from "./memberDecisionModal.js";
import type { Decision } from "./memberDecisionModal.js";
import { MemberUserCell } from "./memberUserCell.js";
import { ConfirmModal } from "./confirmModal.js";
import { Select } from "./select.js";
import { PopupMenu } from "./popupMenu.js";
import type { SignedConnection } from "./signedRequests.js";

export interface MemberRowData {
  userID: string | undefined;
  name: string;
  email: string;
  role: string;
  joined: Date;
  currentUser: boolean;
}

function accessOf(approved: boolean | undefined): {
  key: string;
  label: string;
} {
  if (approved === true) {
    return { key: "approved", label: "Approved" };
  }
  if (approved === false) {
    return { key: "waiting", label: "Waiting for approval" };
  }
  return { key: "unknown", label: "Unknown" };
}

const roleOptions = [
  { value: "org:member", label: "Member" },
  { value: "org:admin", label: "Admin" },
];

export function MemberRow({
  member,
  connection,
  approvals,
  canManage,
  onRoleChange,
  onRemove,
}: {
  member: MemberRowData;
  connection: SignedConnection | undefined;
  approvals: ApprovedMembers;
  canManage: boolean;
  onRoleChange: (role: string) => void;
  onRemove: () => Promise<unknown>;
}) {
  const [deciding, setDeciding] = useState<Decision>();
  const [removing, setRemoving] = useState(false);
  const { label: copyLabel, copy } = useCopy(member.userID ?? "");
  const approved = approvals.approved(member.userID);
  const access = accessOf(approved);
  const shown = member.name || member.email || "Member";
  const userID = member.userID;
  return (
    <tr>
      <td>
        <MemberUserCell
          name={member.name}
          email={member.email}
          userID={member.userID}
          currentUser={member.currentUser}
        />
      </td>
      <td>
        <span className="access-pill" data-access={access.key}>
          {access.label}
        </span>
      </td>
      {canManage && (
        <td>
          <Select
            label={`Role for ${shown}`}
            value={member.role}
            options={roleOptions}
            onChange={onRoleChange}
          />
        </td>
      )}
      {!canManage && (
        <td className="member-role-text">{roleLabel(member.role)}</td>
      )}
      <td className="member-joined">{formatDate(member.joined)}</td>
      <td>
        {(canManage || userID) && (
        <PopupMenu label={`Actions for ${shown}`}>
          {(close) => (
            <>
              {connection && userID && approved !== true && (
                <button
                  role="menuitem"
                  onClick={() => {
                    close();
                    setDeciding("approve");
                  }}
                >
                  Approve access
                </button>
              )}
              {connection && userID && approved !== false && (
                <button
                  role="menuitem"
                  onClick={() => {
                    close();
                    setDeciding("remove");
                  }}
                >
                  Revoke access
                </button>
              )}
              {userID && (
                <button role="menuitem" onClick={() => void copy()}>
                  {(copyLabel === "Copy" && "Copy user ID") || copyLabel}
                </button>
              )}
              {canManage && (
                <>
                  <span className="popup-menu-divider" role="separator" />
                  <button
                    role="menuitem"
                    className="popup-menu-danger"
                    disabled={member.currentUser}
                    onClick={() => {
                      close();
                      setRemoving(true);
                    }}
                  >
                    Remove from Organization
                  </button>
                </>
              )}
            </>
          )}
        </PopupMenu>
        )}
        {deciding && connection && userID && (
          <MemberDecisionModal
            connection={connection}
            decision={deciding}
            name={shown}
            userID={userID}
            onClose={() => setDeciding(undefined)}
            onDecided={() => {
              approvals.record(userID, deciding);
              setDeciding(undefined);
            }}
          />
        )}
        {removing && (
          <ConfirmModal
            title={`Remove ${shown} from the Organization?`}
            text={`${shown} leaves the Clerk Organization and loses access to this Console.`}
            actionLabel="Remove"
            failure="The member could not be removed."
            onConfirm={onRemove}
            onClose={() => setRemoving(false)}
          />
        )}
      </td>
    </tr>
  );
}
