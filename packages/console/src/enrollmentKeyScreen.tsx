import { useEffect, useState } from "react";
import { PasskeysPanel } from "./passkeysPanel.js";
import { RecoveryKeyForm } from "./recoveryKeyForm.js";
import { RotationForm } from "./rotationForm.js";
import type { SignedConnection } from "./signedRequests.js";

type RecoveryState = "reading" | "set" | "unset";

export function EnrollmentKeyScreen({
  connection,
}: {
  connection: SignedConnection;
}) {
  const [recovery, setRecovery] = useState<RecoveryState>("reading");

  useEffect(() => {
    let live = true;
    if (!connection.readOrganization) {
      setRecovery("unset");
      return;
    }
    void connection.readOrganization().then((outcome) => {
      if (!live) {
        return;
      }
      if (outcome.kind === "ok" && outcome.value.hasRecoveryKey === true) {
        setRecovery("set");
        return;
      }
      setRecovery("unset");
    });
    return () => {
      live = false;
    };
  }, [connection]);

  return (
    <section className="single-screen" aria-label="Enrollment key">
      <div className="screen-heading">
        <h1>Enrollment key</h1>
      </div>
      <p className="helper-text">
        The enrollment key approves API keys and Members. Its private key stays
        in your files: this page reads it in your browser, signs the change and
        sends only public keys and signatures.
      </p>
      {recovery === "set" && (
        <p className="helper-text">
          This Organization has a recovery key. Keep recovery-key.pem offline:
          it replaces a lost enrollment key below.
        </p>
      )}
      <PasskeysPanel connection={connection} />
      {recovery === "unset" && <RecoveryKeyForm connection={connection} />}
      <RotationForm connection={connection} />
    </section>
  );
}
