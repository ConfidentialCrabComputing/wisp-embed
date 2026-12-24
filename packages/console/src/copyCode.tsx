import { useCopy } from "./clipboard.js";

export function CopyCode({ label, text }: { label: string; text: string }) {
  const { label: action, copy } = useCopy(text);
  return (
    <div className="copy-code">
      <pre>{text}</pre>
      <button type="button" className="outline-button" aria-label={`Copy ${label}`} onClick={() => void copy()}>
        {action}
      </button>
    </div>
  );
}
