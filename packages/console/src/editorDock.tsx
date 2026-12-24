import { useEffect } from "react";
import type { ReactNode } from "react";

export interface Notice {
  tone: "good" | "bad";
  text: string;
}

const goodNoticeMs = 8_000;

/**
 * The foot of an Assistant page: the last message, and what waits to be
 * saved. It floats over room that the page always keeps for it, so nothing
 * moves when it appears.
 */
export function EditorDock({ notice, onDismiss, children }: { notice: Notice | undefined; onDismiss: () => void; children?: ReactNode }) {
  useEffect(() => {
    if (notice?.tone !== "good") {
      return;
    }
    const timer = setTimeout(onDismiss, goodNoticeMs);
    return () => clearTimeout(timer);
  }, [notice]);
  return (
    <div className="dock">
      <div className="dock-items">
        {notice && (
          <div className="dock-notice" data-tone={notice.tone}>
            <p role="status">{notice.text}</p>
            <button type="button" aria-label="Close the message" onClick={onDismiss}>
              ×
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

export function DockBar({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="dock-bar">
      <p>
        <strong>{title}</strong>
        <span>{detail}</span>
      </p>
      <div>{children}</div>
    </div>
  );
}
