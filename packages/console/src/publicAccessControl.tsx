import { useState } from "react";
import type { Assistant } from "./assistantForm.js";
import { ConfirmModal } from "./confirmModal.js";

export function PublicAccessControl({
  assistant,
  saving,
  edited,
  onChange,
}: {
  assistant: Assistant;
  saving: boolean;
  edited: boolean;
  onChange: (on: boolean) => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const on = assistant.document.publicAccess === true;
  let state = "Public access is suspended. No page gets a new Session Token or starts a Turn; the history stays, and a running Turn can still be stopped.";
  let action = "Turn on public access";
  let title = "Turn on public access?";
  let text = `Pages on the allowed origins get Session Tokens again and start Turns of ${assistant.document.name}, within its budgets.`;
  if (on) {
    state = "Public access is on. Pages on the allowed origins get Session Tokens and start Turns within the budgets.";
    action = "Suspend public access";
    title = "Suspend public access?";
    text = `No page gets a new Session Token for ${assistant.document.name}, and earlier tokens start no new Turn. Conversations stay until retention removes them, and a running Turn can still be stopped.`;
  }
  return (
    <div className="public-access">
      <p className="public-access-state" role="status">
        {state}
      </p>
      <button
        type="button"
        className="secondary-button"
        disabled={saving || (edited && !on)}
        onClick={() => setAsking(true)}
      >
        {action}
      </button>
      {edited && !on && (
        <p className="helper-text">
          Save or discard your changes before you turn on public access.
        </p>
      )}
      {asking && (
        <ConfirmModal
          title={title}
          text={text}
          actionLabel={action}
          failure="Public access did not change, or the service did not confirm it. Read the message at the top, then try again."
          onConfirm={() => onChange(!on)}
          onClose={() => setAsking(false)}
        />
      )}
    </div>
  );
}
