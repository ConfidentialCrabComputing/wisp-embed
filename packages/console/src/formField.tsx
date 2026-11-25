import type { ReactNode } from "react";

export function Field({
  label,
  error,
  children,
}: {
  label: string;
  error: string | undefined;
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
      </label>
    </div>
  );
}
