import { useState } from "react";
import { Modal } from "./modal.js";

export function ConfirmModal({
  title,
  text,
  actionLabel,
  failure,
  isHarmless = false,
  onConfirm,
  onClose,
}: {
  title: string;
  text: string;
  actionLabel: string;
  failure: string;
  isHarmless?: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  let actionClass = "danger-solid";
  if (isHarmless) {
    actionClass = "cta-button";
  }

  async function confirm(): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
      onClose();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <Modal title={title} busy={busy} onClose={onClose}>
      <section className="modal-section" aria-label={actionLabel}>
        <p className="helper-text">{text}</p>
        {failed && (
          <p className="error" role="alert">
            {failure}
          </p>
        )}
        <div className="actions modal-split">
          <button
            className="secondary-button"
            disabled={busy}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            className={actionClass}
            disabled={busy}
            onClick={() => void confirm()}
          >
            {actionLabel}
          </button>
        </div>
      </section>
    </Modal>
  );
}
