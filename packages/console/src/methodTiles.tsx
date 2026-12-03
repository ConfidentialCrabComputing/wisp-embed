export type SignMethod = "passkey" | "keyFile";

export interface Choice<T extends string> {
  key: T;
  title: string;
  detail: string;
}

export function ChoiceTiles<T extends string>({
  label,
  choices,
  value,
  onChange,
}: {
  label: string;
  choices: Choice<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="method-tiles" role="radiogroup" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={choice.key}
          type="button"
          role="radio"
          aria-checked={value === choice.key}
          aria-label={choice.title}
          onClick={() => onChange(choice.key)}
        >
          <strong>{choice.title}</strong>
          <span>{choice.detail}</span>
        </button>
      ))}
    </div>
  );
}

export function MethodTiles({
  method,
  keyTitle = "The enrollment key file",
  onChange,
}: {
  method: SignMethod;
  keyTitle?: string;
  onChange: (method: SignMethod) => void;
}) {
  return (
    <ChoiceTiles
      label="Sign with"
      value={method}
      onChange={onChange}
      choices={[
        {
          key: "passkey",
          title: "A passkey",
          detail: "Touch ID, a security key or your password manager.",
        },
        {
          key: "keyFile",
          title: keyTitle,
          detail: "enrollment-key.pem, from when the Organization was created.",
        },
      ]}
    />
  );
}
