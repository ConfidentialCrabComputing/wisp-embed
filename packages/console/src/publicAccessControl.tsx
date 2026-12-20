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
  onChange: (reviewed: Assistant, on: boolean) => Promise<void>;
}) {
  const [asking, setAsking] = useState<Assistant>();
  const on = assistant.document.publicAccess === true;
  let state = "Public access is suspended. No page gets a new Session Token or starts a Turn; the history stays, and a running Turn can still be stopped.";
  let action = "Turn on public access";
  if (on) {
    state = "Public access is on. Pages on the allowed origins get Session Tokens and start Turns within the budgets.";
    action = "Suspend public access";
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
        onClick={() => setAsking(assistant)}
      >
        {action}
      </button>
      {edited && !on && (
        <p className="helper-text">
          Save or discard your changes before you turn on public access.
        </p>
      )}
      {asking && (
        <ConfirmPublicAccess
          reviewed={asking}
          onConfirm={(turnOn) => onChange(asking, turnOn)}
          onClose={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}

/*
 * Asks about the version shown when the Member opened the question, so a
 * refresh behind the open question changes neither the question nor what
 * the confirmation sends.
 */
function ConfirmPublicAccess({
  reviewed,
  onConfirm,
  onClose,
}: {
  reviewed: Assistant;
  onConfirm: (turnOn: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const turnOn = reviewed.document.publicAccess !== true;
  let action = "Suspend public access";
  let title = "Suspend public access?";
  let text = `No page gets a new Session Token for ${reviewed.document.name}, and earlier tokens start no new Turn. Conversations stay until retention removes them, and a running Turn can still be stopped.`;
  if (turnOn) {
    action = "Turn on public access";
    title = "Turn on public access?";
    text = `Pages on the allowed origins get Session Tokens again and start Turns of ${reviewed.document.name}, within its budgets.`;
  }
  return (
    <ConfirmModal
      title={title}
      text={text}
      actionLabel={action}
      failure="Public access did not change, or the service did not confirm it. Read the message at the top, then try again."
      onConfirm={() => onConfirm(turnOn)}
      onClose={onClose}
    />
  );
}
