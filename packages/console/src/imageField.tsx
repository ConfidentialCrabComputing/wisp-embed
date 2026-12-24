import { useRef, useState } from "react";
import type { ReactNode } from "react";
import { imageFrom } from "./imageFile.js";
import type { ImageTarget } from "./imageFile.js";

export function ImageField({ label, preview, action, target, hint, removable, onChange, onRemove }: { label: string; preview: ReactNode; action: string; target: ImageTarget; hint?: string; removable: boolean; onChange: (image: string) => void; onRemove: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  async function choose(file: File | undefined): Promise<void> {
    if (!file) {
      return;
    }
    setFailed(false);
    try {
      onChange(await imageFrom(file, target));
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className="look-field">
      <span className="field-label">{label}</span>
      <div className="look-image">
        {preview}
        <button type="button" className="outline-button" aria-label={`${action}: ${label}`} onClick={() => input.current?.click()}>
          {action}
        </button>
        {removable && (
          <button type="button" className="look-remove" aria-label={`Remove: ${label}`} onClick={onRemove}>
            Remove
          </button>
        )}
        <input
          ref={input}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp"
          aria-label={label}
          onChange={(event) => {
            void choose(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {failed && (
        <p className="field-error" role="alert">
          This image could not be used. Choose another PNG, JPEG or WebP file.
        </p>
      )}
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}
