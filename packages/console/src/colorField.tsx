export function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) {
  return (
    <label className="look-field">
      <span className="field-label">{label}</span>
      <span className="look-color">
        <span className="look-swatch" style={{ background: value }} aria-hidden="true" />
        <span>{value.toUpperCase()}</span>
        <span className="select-chevron" aria-hidden="true" />
        <input type="color" value={value} onChange={(event) => onChange(event.target.value.toLowerCase())} />
      </span>
    </label>
  );
}
