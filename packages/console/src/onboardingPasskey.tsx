import { useState } from "react";
import type { EnrollmentSigner } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import { passkeysSupported } from "./passkeyBrowser.js";
import { registerPasskey } from "./signedPasskeys.js";
import { signedFailureMessage } from "./signedMessages.js";
import type { SignedConnection } from "./signedRequests.js";

/*
 * The optional passkey step of the creation. The enrollment key that this
 * browser just made signs the registration, so no file is loaded again. The
 * service accepts it while Wisp has not approved the Organization yet.
 */
export function OnboardingPasskey({
  connection,
  organizationID,
  enrollment,
  onDone,
}: {
  connection: SignedConnection;
  organizationID: string;
  enrollment: EnrollmentSigner;
  onDone: (added: boolean) => void;
}) {
  const supported = passkeysSupported();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();

  async function add(): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await registerPasskey(
      { connection, signer: enrollment, organizationID },
      name.trim(),
      [],
    );
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    onDone(true);
  }

  let label = "Add a passkey";
  if (busy) {
    label = "Adding…";
  }
  return (
    <section className="wizard-stage" aria-label="Add a passkey">
      <h2>Add a passkey</h2>
      <p className="helper-text">
        Wisp received the request. You can add a passkey later in Enrollment
        key.
      </p>
      {!supported && (
        <p className="helper-text">This browser does not support passkeys.</p>
      )}
      {supported && (
        <Field label="Passkey name" error={undefined}>
          <input
            autoComplete="off"
            maxLength={80}
            placeholder="MacBook"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="actions">
        <button
          className="secondary-button"
          disabled={busy}
          onClick={() => onDone(false)}
        >
          Skip
        </button>
        {supported && (
          <button
            className="cta-button"
            disabled={busy || !name.trim()}
            onClick={() => void add()}
          >
            {label}
          </button>
        )}
      </div>
    </section>
  );
}
