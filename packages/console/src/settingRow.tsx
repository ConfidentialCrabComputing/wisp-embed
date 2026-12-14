import type { ReactNode } from "react";

export function SettingRow({
  title,
  description,
  value,
  action,
  onAction,
}: {
  title: string;
  description: string;
  value: ReactNode;
  action: string | undefined;
  onAction: () => void;
}) {
  return (
    <section className="setting-row" aria-label={title}>
      <div className="setting-row-head">
        <div>
          <h2>{title}</h2>
          <p>{description}</p>
        </div>
        <span className="setting-row-value">{value}</span>
        <span className="setting-row-action">
          {action && (
            <button className="quiet" onClick={onAction}>
              {action}
            </button>
          )}
        </span>
      </div>
    </section>
  );
}
