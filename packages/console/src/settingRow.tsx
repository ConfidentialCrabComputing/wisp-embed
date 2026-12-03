import type { ReactNode } from "react";

export function SettingRow({
  title,
  description,
  value,
  action,
  open,
  onToggle,
  children,
}: {
  title: string;
  description: string;
  value: ReactNode;
  action: string | undefined;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  let actionLabel = action;
  if (open) {
    actionLabel = "Close";
  }
  return (
    <section className="setting-row" aria-label={title}>
      <div className="setting-row-head">
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <span className="setting-row-value">{value}</span>
        <span className="setting-row-action">
          {actionLabel && (
            <button className="quiet" aria-expanded={open} onClick={onToggle}>
              {actionLabel}
            </button>
          )}
        </span>
      </div>
      {open && <div className="setting-row-body">{children}</div>}
    </section>
  );
}
