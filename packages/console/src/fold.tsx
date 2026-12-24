import { useState } from "react";
import type { ReactNode } from "react";

export function Fold({ title, summary, hasError = false, children }: { title: string; summary?: string; hasError?: boolean; children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <details className="fold" open={isOpen || hasError} onToggle={(event) => setIsOpen(event.currentTarget.open)}>
      <summary>
        <strong>{title}</strong>
        {summary && <span>{summary}</span>}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}
