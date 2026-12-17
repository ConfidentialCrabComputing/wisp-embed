import type { ReactNode } from "react";

export function Field({
  label,
  error,
  warning,
  children,
}: {
  label: string;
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
    </div>
  );
}
