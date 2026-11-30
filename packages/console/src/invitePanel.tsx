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
    <div className="invite-panel">
      <h2>Invite new members</h2>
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
        <label className="role-select">
          <span className="visually-hidden">Invitation role</span>
          <select value={role} onChange={(event) => onRoleChange(event.target.value)}>
            <option value="org:member">Role: Member</option>
            <option value="org:admin">Role: Admin</option>
          </select>
        </label>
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
