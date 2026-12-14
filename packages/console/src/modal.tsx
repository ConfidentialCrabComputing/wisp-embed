import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

/*
 * A centered dialog over a scrim. Escape, the scrim and Close close it,
 * except while busy, so a signed request in flight is not cut. It takes the
 * focus when it opens.
 */
export function Modal({
  title,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.focus();
  }, []);

  function close(): void {
    if (!busy) {
      onClose();
    }
  }

  return createPortal(
    <div className="dialog-scrim" onClick={close}>
      <div
        ref={dialog}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            close();
          }
        }}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <button
            className="modal-close"
            aria-label="Close"
            disabled={busy}
            onClick={close}
          >
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
