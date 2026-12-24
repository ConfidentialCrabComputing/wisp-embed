import type { ReactNode } from "react";

export function Field({
  label,
  hint,
  error,
  warning,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error: string | undefined;
  warning?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label>
        <span>{label}</span>
        {children}
        {error && (
          <span className="field-error" role="alert">
            {error}
          </span>
        )}
        {!error && warning && (
          <span className="field-warning" role="status">
            {warning}
          </span>
        )}
      </label>
      {hint && !error && !warning && <p className="field-hint">{hint}</p>}
    </div>
  );
}
