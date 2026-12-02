import { useState } from "react";
import { generateEnrollmentKey } from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { SignerFields } from "./keyFiles.js";
import { SaveKeys, useGeneration } from "./keySaving.js";
import { rotateEnrollmentKey } from "./signedKeyRequests.js";
import { signedFailureMessage } from "./signedMessages.js";
import { keySigningOf } from "./signedRequests.js";
import type { KeySigning, SignedConnection } from "./signedRequests.js";

export function RecoveryKeyForm({
  connection,
}: {
  connection: SignedConnection;
}) {
  const [signing, setSigning] = useState<KeySigning>();
  const generation = useGeneration<GeneratedKey>();
  const recovery = generation.current;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [done, setDone] = useState(false);
  const [locked, setLocked] = useState(false);

  async function send(current: KeySigning, next: GeneratedKey): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    const outcome = await rotateEnrollmentKey(current, {
      signer: "enrollment",
      enrollmentPublicKey: current.signer.publicKey,
      recoveryPublicKey: next.publicKey,
      revokeAllKeys: false,
    });
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      setLocked(
        outcome.kind === "refused" && outcome.error === "recoveryKeyLocked",
      );
      return;
    }
    setSigning(undefined);
    generation.clear();
    setDone(true);
  }

  if (done) {
    return (
      <section
        className="key-form onboarding"
        aria-label="Set the recovery key"
      >
        <h2>Set the recovery key</h2>
        <p className="message" role="status">
          The recovery key is set. Move recovery-key.pem offline now, away from
          the enrollment key.
        </p>
      </section>
    );
  }
  let label = "Set the recovery key";
  if (busy) {
    label = "Setting…";
  }
  return (
    <section className="key-form onboarding" aria-label="Set the recovery key">
      <h2>Set the recovery key</h2>
      <p className="helper-text">
        The recovery key replaces a lost enrollment key. Your browser makes it;
        Wisp never receives it. When a recovery key is already set, only it can
        replace it.
      </p>
      {!recovery && (
        <SignerFields
          connection={connection}
          keyLabel="Enrollment key file"
          onSigning={(signing) => setSigning(keySigningOf(signing))}
        />
      )}
      {!recovery && (
        <div className="actions">
          <button
            className="secondary-button"
            disabled={!signing || generation.generating}
            onClick={() => void generation.generate(generateEnrollmentKey)}
          >
            Generate a recovery key
          </button>
        </div>
      )}
      {recovery && (
        <SaveKeys
          generationID={recovery.generationID}
          files={[{ fileName: "recovery-key.pem", pem: recovery.value.pem }]}
          confirmation="I saved recovery-key.pem"
          saved={generation.saved}
          onSavedChange={generation.setSaved}
        />
      )}
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      {recovery && signing && (
        <div className="actions">
          <button
            className="cta-button"
            disabled={!generation.saved || busy || locked}
            onClick={() => void send(signing, recovery.value)}
          >
            {label}
          </button>
        </div>
      )}
    </section>
  );
}
