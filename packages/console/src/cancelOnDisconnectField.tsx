import { useId } from "react";
import { Field } from "./formField.js";

export function CancelOnDisconnectField({
  checked,
  error,
  onChange,
}: {
  checked: boolean;
  error: string | undefined;
  onChange: (checked: boolean) => void;
}) {
  const helperID = useId();
  return (
    <>
      <Field label="Cancel replies on disconnect" error={error}>
        <input
          type="checkbox"
          checked={checked}
          aria-describedby={helperID}
          onChange={(event) => onChange(event.target.checked)}
        />
      </Field>
      <p id={helperID} className="helper-text">
        Stops a reply 5 seconds after the End User&apos;s page stops
        following it (the page closes, reloads or leaves the Conversation),
        unless the page picks the reply up again within that time. Off keeps
        the reply running so the page can recover it.
      </p>
    </>
  );
}
