import { useCallback, useRef, useState } from "react";
import dotsIcon from "./icons/353df.svg";
import { useOutsideDismiss } from "./outsideDismiss.js";

export interface RowActionsProps {
  label: string;
  actionLabel: string;
  question: string;
  failure: string;
  disabled?: boolean;
  onConfirm: () => Promise<unknown>;
}

export function RowActions({
  label,
  actionLabel,
  question,
  failure,
  disabled = false,
  onConfirm,
}: RowActionsProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const container = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setConfirming(false);
    setFailed(false);
  }, []);
  useOutsideDismiss(container, open && !busy, close);

  async function confirm(): Promise<void> {
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
      close();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  return (
    <div ref={container} className="row-actions">
      <button
        type="button"
        className="icon-button"
        aria-label={label}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          setOpen(true);
        }}
      >
        <img src={dotsIcon} alt="" />
      </button>
      {open && (
        <div className="popover row-menu">
          {!confirming && (
            <button type="button" onClick={() => setConfirming(true)}>
              {actionLabel}
            </button>
          )}
          {confirming && (
            <>
              <p className="row-menu-question">{question}</p>
              {failed && (
                <p className="error" role="alert">
                  {failure}
                </p>
              )}
              <span className="row-menu-buttons">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={close}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="danger-solid"
                  disabled={busy}
                  onClick={() => void confirm()}
                >
                  {actionLabel}
                </button>
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
