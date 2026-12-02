import { useState } from "react";
import { generateEnrollmentKey } from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import { SignerFields } from "./keyFiles.js";
import { SaveKeys, useGeneration } from "./keySaving.js";
import type { KeyToSave } from "./keySaving.js";
import { rotateEnrollmentKey } from "./signedKeyRequests.js";
import { signedFailureMessage } from "./signedMessages.js";
import { keySigningOf } from "./signedRequests.js";
import type { KeySigning, SignedConnection } from "./signedRequests.js";

type Signer = "enrollment" | "recovery";

interface NextKeys {
  enrollment: GeneratedKey;
  recovery: GeneratedKey | undefined;
}

function filesOf(next: NextKeys): KeyToSave[] {
  const files = [{ fileName: "enrollment-key.pem", pem: next.enrollment.pem }];
  if (next.recovery) {
    files.push({ fileName: "recovery-key.pem", pem: next.recovery.pem });
  }
  return files;
}

function doneMessage(signer: Signer, next: NextKeys): string {
  let text =
    "The enrollment key is replaced. The old enrollment-key.pem is now useless: delete it, and use the new file.";
  if (signer === "recovery" && next.recovery) {
    text +=
      " The old recovery-key.pem is useless too: move the new one offline.";
  }
  if (signer === "recovery") {
    text +=
      " Every passkey is removed: add passkeys again with the new enrollment key.";
  }
  return text;
}

export function RotationForm({ connection }: { connection: SignedConnection }) {
  const [signer, setSigner] = useState<Signer>("enrollment");
  const [signing, setSigning] = useState<KeySigning>();
  const [revokeAllKeys, setRevokeAllKeys] = useState(false);
  const [newRecovery, setNewRecovery] = useState(false);
  const generation = useGeneration<NextKeys>();
  const next = generation.current;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [done, setDone] = useState<string>();

  function chooseSigner(choice: Signer): void {
    setSigner(choice);
    setSigning(undefined);
    setNewRecovery(false);
  }

  async function generate(): Promise<NextKeys> {
    let recovery: GeneratedKey | undefined;
    if (signer === "recovery" && newRecovery) {
      recovery = await generateEnrollmentKey();
    }
    return { enrollment: await generateEnrollmentKey(), recovery };
  }

  async function send(current: KeySigning, keys: NextKeys): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await rotateEnrollmentKey(current, {
      signer,
      enrollmentPublicKey: keys.enrollment.publicKey,
      recoveryPublicKey: keys.recovery?.publicKey,
      revokeAllKeys,
    });
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setSigning(undefined);
    generation.clear();
    setDone(doneMessage(signer, keys));
  }

  let keyLabel = "Current enrollment key file";
  if (signer === "recovery") {
    keyLabel = "Recovery key file";
  }
  let label = "Replace the enrollment key";
  if (busy) {
    label = "Replacing…";
  }
  return (
    <section
      className="key-form onboarding"
      aria-label="Replace the enrollment key"
    >
      <h2>Replace the enrollment key</h2>
      {done && (
        <p className="message" role="status">
          {done}
        </p>
      )}
      {!done && !next && (
        <>
          <fieldset className="key-reach">
            <legend>Sign with</legend>
            <label>
              <input
                type="radio"
                name="signer"
                checked={signer === "enrollment"}
                onChange={() => chooseSigner("enrollment")}
              />
              The current enrollment key
            </label>
            <label>
              <input
                type="radio"
                name="signer"
                checked={signer === "recovery"}
                onChange={() => chooseSigner("recovery")}
              />
              The recovery key (the enrollment key is lost)
            </label>
          </fieldset>
          <SignerFields
            key={signer}
            connection={connection}
            keyLabel={keyLabel}
            onSigning={(signing) => setSigning(keySigningOf(signing))}
          />
          <Field label="Also revoke every API key" error={undefined}>
            <input
              type="checkbox"
              checked={revokeAllKeys}
              onChange={(event) => setRevokeAllKeys(event.target.checked)}
            />
          </Field>
          {signer === "recovery" && (
            <p className="helper-text">
              A change signed with the recovery key also removes every
              passkey of the Organization.
            </p>
          )}
          {signer === "recovery" && (
            <Field label="Also set a new recovery key" error={undefined}>
              <input
                type="checkbox"
                checked={newRecovery}
                onChange={(event) => setNewRecovery(event.target.checked)}
              />
            </Field>
          )}
          <div className="actions">
            <button
              className="secondary-button"
              disabled={!signing || generation.generating}
              onClick={() => void generation.generate(generate)}
            >
              Generate the new key
            </button>
          </div>
        </>
      )}
      {next && (
        <>
          <p className="helper-text">
            Download the new key before you send the change. After it, only the
            new file approves keys and Members.
          </p>
          <SaveKeys
            generationID={next.generationID}
            files={filesOf(next.value)}
            confirmation="I saved the new files"
            saved={generation.saved}
            onSavedChange={generation.setSaved}
          />
        </>
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {next && signing && (
        <div className="actions">
          <button
            className="cta-button"
            disabled={!generation.saved || busy}
            onClick={() => void send(signing, next.value)}
          >
            {label}
          </button>
        </div>
      )}
    </section>
  );
}
