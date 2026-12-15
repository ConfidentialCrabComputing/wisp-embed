import { realtimeLanguages } from "@usewisp/embed-protocol/realtimeDictation";
import { useId } from "react";
import { Field } from "./formField.js";

const languageNames = new Intl.DisplayNames(["en"], { type: "language" });

const measuredLanguages = new Intl.ListFormat("en", {
  type: "conjunction",
}).format(realtimeLanguages.map((code) => languageNames.of(code) ?? code));

export function RealtimeDictationField({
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
      <Field label="Realtime dictation" error={error}>
        <input
          type="checkbox"
          checked={checked}
          aria-describedby={helperID}
          onChange={(event) => onChange(event.target.checked)}
        />
      </Field>
      <p id={helperID} className="helper-text">
        Shows the text while the End User speaks, in {measuredLanguages}. Audio
        goes through Tinfoil&apos;s router, which wisp-proxy attests, to a
        model enclave that wisp-proxy does not attest. Once the service accepts
        a realtime dictation, it does not fall back to a clip.
      </p>
    </>
  );
}
