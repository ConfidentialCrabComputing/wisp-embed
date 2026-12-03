import { useOrganization, useOrganizationList, useUser } from "@clerk/react";
import { useState } from "react";
import organizationIcon from "./icons/e62e3.svg";
import { Modal } from "./modal.js";

const leaveFailure =
  "You could not leave this Organization. An Organization keeps at least one admin: make another Member an admin first, or try again.";

/*
 * The Organization's profile and the way to leave it. Leaving uses the
 * signed-in user's own membership, then clears the active Organization, so
 * the Console shows the Organization choice.
 */
export function OrganizationModal({ onClose }: { onClose: () => void }) {
  const { organization } = useOrganization();
  const { user } = useUser();
  const { setActive } = useOrganizationList();
  const [leaving, setLeaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const name = organization?.name ?? "this Organization";

  async function leave(): Promise<void> {
    if (!organization || !user) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    try {
      await user.leaveOrganization(organization.id);
      await setActive?.({ organization: null });
      onClose();
    } catch {
      setFailure(leaveFailure);
    }
    setBusy(false);
  }

  let confirmLabel = "Confirm leave";
  if (busy) {
    confirmLabel = "Leaving…";
  }
  return (
    <Modal title="Organization" busy={busy} onClose={onClose}>
      <section className="modal-section" aria-label="Organization profile">
        <div className="organization-profile">
          <span className="organization-profile-avatar">
            <img src={organizationIcon} alt="" />
          </span>
          <strong>{organization?.name}</strong>
        </div>
      </section>
      <section className="modal-section" aria-label="Leave organization">
        <h3>Leave organization</h3>
        <p className="helper-text">
          You lose access to {name} and to its Console. An admin can invite you
          again.
        </p>
        {failure && (
          <p className="error" role="alert">
            {failure}
          </p>
        )}
        {!leaving && (
          <div className="actions">
            <button className="danger-button" onClick={() => setLeaving(true)}>
              Leave organization
            </button>
          </div>
        )}
        {leaving && (
          <div className="actions modal-split">
            <button
              className="secondary-button"
              disabled={busy}
              onClick={() => setLeaving(false)}
            >
              Cancel
            </button>
            <button
              className="danger-solid"
              disabled={busy}
              onClick={() => void leave()}
            >
              {confirmLabel}
            </button>
          </div>
        )}
      </section>
    </Modal>
  );
}
