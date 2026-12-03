export type SignMethod = "passkey" | "keyFile";

export function MethodTiles({
  method,
  onChange,
}: {
  method: SignMethod;
  onChange: (method: SignMethod) => void;
}) {
  const tiles: { key: SignMethod; title: string; detail: string }[] = [
    {
      key: "passkey",
      title: "A passkey",
      detail: "Touch ID, a security key or your password manager.",
    },
    {
      key: "keyFile",
      title: "The enrollment key file",
      detail: "enrollment-key.pem, from when the Organization was created.",
    },
  ];
  return (
    <div className="method-tiles" role="radiogroup" aria-label="Sign with">
      {tiles.map((tile) => (
        <button
          key={tile.key}
          role="radio"
          aria-checked={method === tile.key}
          aria-label={tile.title}
          onClick={() => onChange(tile.key)}
        >
          <strong>{tile.title}</strong>
          <span>{tile.detail}</span>
        </button>
      ))}
    </div>
  );
}
