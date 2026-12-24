import { useId, useState } from "react";
import { fromQuantity, grouped, toQuantity } from "./quantity.js";
import type { Unit, Units } from "./quantity.js";
import { Select } from "./select.js";

interface NumberFieldProps {
  label: string;
  value: string;
  hint?: string;
  error: string | undefined;
  warning?: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

function FieldNote({ noteID, hint, error, warning }: { noteID: string; hint?: string; error: string | undefined; warning?: string }) {
  if (error) {
    return (
      <span id={noteID} className="field-error" role="alert">
        {error}
      </span>
    );
  }
  if (warning) {
    return (
      <span id={noteID} className="field-warning" role="status">
        {warning}
      </span>
    );
  }
  return (
    <span id={noteID} className="field-hint">
      {hint}
    </span>
  );
}

/** A stored whole number, shown with its thousands apart. What is typed stays as typed until the field is left. */
export function CountField({ label, value, hint, error, warning, placeholder, disabled = false, onChange }: NumberFieldProps) {
  const inputID = useId();
  const noteID = useId();
  const [typed, setTyped] = useState<string>();
  return (
    <div className="field">
      <label htmlFor={inputID}>{label}</label>
      <input
        id={inputID}
        inputMode="numeric"
        autoComplete="off"
        aria-describedby={noteID}
        aria-invalid={error !== undefined}
        placeholder={placeholder}
        disabled={disabled}
        value={typed ?? grouped(value)}
        onBlur={() => setTyped(undefined)}
        onChange={(event) => {
          setTyped(event.target.value);
          onChange(event.target.value.replaceAll(/[\s,]/g, ""));
        }}
      />
      <FieldNote noteID={noteID} hint={hint} error={error} warning={warning} />
    </div>
  );
}

/** A stored whole number, shown and typed in the unit that a person would use. */
export function QuantityField({ label, value, units, emptyUnit, hint, error, warning, placeholder, disabled = false, onChange }: NumberFieldProps & { units: Units; emptyUnit: Unit }) {
  const inputID = useId();
  const noteID = useId();
  const [quantity, setQuantity] = useState(() => toQuantity(value, units, emptyUnit));
  let shown = quantity;
  if (fromQuantity(quantity) !== value) {
    shown = toQuantity(value, units, emptyUnit);
    setQuantity(shown);
  }
  const change = (next: typeof shown) => {
    setQuantity(next);
    onChange(fromQuantity(next));
  };
  return (
    <div className="field">
      <label htmlFor={inputID}>{label}</label>
      <div className="quantity">
        <input id={inputID} inputMode="decimal" autoComplete="off" aria-describedby={noteID} aria-invalid={error !== undefined} placeholder={placeholder} disabled={disabled} value={shown.amount} onChange={(event) => change({ ...shown, amount: event.target.value })} />
        <Select label={`Unit: ${label}`} value={shown.unit.label} disabled={disabled} options={units.map((unit) => ({ value: unit.label, label: unit.label }))} onChange={(chosen) => change({ ...shown, unit: units.find((unit) => unit.label === chosen) ?? shown.unit })} />
      </div>
      <FieldNote noteID={noteID} hint={hint} error={error} warning={warning} />
    </div>
  );
}
