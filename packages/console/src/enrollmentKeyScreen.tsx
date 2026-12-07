import { useEffect, useState } from "react";
import { RefreshButton, useRefreshEpoch } from "./refresh.js";
import { PasskeysPanel } from "./passkeysPanel.js";
import { RecoveryKeyForm } from "./recoveryKeyForm.js";
import { Modal } from "./modal.js";
import { RotationForm } from "./rotationForm.js";
import { SettingRow } from "./settingRow.js";
import type { SignedConnection } from "./signedRequests.js";

type RecoveryState = "reading" | "set" | "unset";

export function EnrollmentKeyScreen({
  connection,
}: {
  connection: SignedConnection;
}) {
  const [recovery, setRecovery] = useState<RecoveryState>("reading");
  const [open, setOpen] = useState<"replace" | "recovery">();
  const epoch = useRefreshEpoch();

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
  }, [connection, epoch]);

  const recoveryValues: Record<RecoveryState, string> = {
    reading: "Reading…",
    set: "Set",
    unset: "Not set",
  };
  let recoveryDescription =
    "Replaces a lost enrollment key. Keep recovery-key.pem offline, away from the enrollment key.";
  if (recovery === "unset") {
    recoveryDescription =
      "Not set yet: without it, a lost enrollment key cannot be replaced.";
  }
  return (
    <section className="single-screen" aria-label="Enrollment key">
      <div className="screen-heading">
        <h1>Enrollment key</h1>
        <RefreshButton />
      </div>
      <p className="helper-text">
        The enrollment key approves API keys and Members. Its private key stays
        in your files: this page reads it in your browser, signs the change and
        sends only public keys and signatures.
      </p>
      <div className="setting-rows">
        <PasskeysPanel connection={connection} />
        <SettingRow
          title="Enrollment key"
          description="Approves API keys and Members, and adds or removes passkeys. It stays in your backend's files."
          value={undefined}
          action="Replace"
          onAction={() => setOpen("replace")}
        />
        <SettingRow
          title="Recovery key"
          description={recoveryDescription}
          value={recoveryValues[recovery]}
          action={(recovery === "unset" && "Set up") || undefined}
          onAction={() => setOpen("recovery")}
        />
      </div>
      {open === "replace" && (
        <Modal
          title="Replace the enrollment key"
          onClose={() => setOpen(undefined)}
        >
          <RotationForm connection={connection} />
        </Modal>
      )}
      {open === "recovery" && (
        <Modal title="Set the recovery key" onClose={() => setOpen(undefined)}>
          <RecoveryKeyForm connection={connection} />
        </Modal>
      )}
    </section>
  );
}
