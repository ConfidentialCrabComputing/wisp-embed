import { useId } from "react";

export function SwitchRow({ title, text, checked, disabled = false, error, onChange }: { title: string; text: string; checked: boolean; disabled?: boolean; error?: string; onChange: (checked: boolean) => void }) {
  const textID = useId();
  return (
    <div className="switch-row">
      <label>
        <span>
          <strong>{title}</strong>
          <span id={textID}>{text}</span>
        </span>
        <input type="checkbox" role="switch" aria-label={title} aria-describedby={textID} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      </label>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
