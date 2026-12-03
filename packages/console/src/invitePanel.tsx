import { Select } from "./select.js";

export interface InvitePanelProps {
  emails: string;
  onEmailsChange: (emails: string) => void;
  role: string;
  onRoleChange: (role: string) => void;
  onCancel: () => void;
  onSend: () => void;
}

export function InvitePanel({
  emails,
  onEmailsChange,
  role,
  onRoleChange,
  onCancel,
  onSend,
}: InvitePanelProps) {
  return (
    <div className="invite-panel modal-section">
      <p>
        Enter or paste one or more email addresses, separated by spaces or
        commas.
      </p>
      <textarea
        aria-label="Email addresses"
        placeholder="example@email.com, example2@email.com"
        value={emails}
        onChange={(event) => onEmailsChange(event.target.value)}
      />
      <div>
        <Select
          label="Invitation role"
          value={role}
          options={[
            { value: "org:member", label: "Role: Member" },
            { value: "org:admin", label: "Role: Admin" },
          ]}
          onChange={onRoleChange}
        />
        <span>
          <button className="secondary-button" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="cta-button"
            disabled={emails.trim() === ""}
            onClick={onSend}
          >
            Send invitations
          </button>
        </span>
      </div>
    </div>
  );
}
