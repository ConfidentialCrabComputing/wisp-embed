import { useState } from "react";
import { useConnecting } from "./connectRequest.js";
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
  const connecting = useConnecting();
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

  let title = "Add a passkey";
  let text =
    "Wisp received the request. You can add a passkey later in Enrollment key.";
  let nameLabel = "Passkey name";
  if (connecting) {
    title = "Next time, use your fingerprint or your face";
    text =
      "This is called a passkey. It replaces the key file on this device: you prove that it is you with your fingerprint, your face or the code of the device. You can skip this.";
    nameLabel = "Name of this device";
  }
  let label = "Add a passkey";
  if (busy) {
    label = "Adding…";
  }
  return (
    <section className="wizard-stage" aria-label="Add a passkey">
      <h2>{title}</h2>
      <p className="helper-text">{text}</p>
      {!supported && (
        <p className="helper-text">This browser does not support passkeys.</p>
      )}
      {supported && (
        <Field label={nameLabel} error={undefined}>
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
