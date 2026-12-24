import { useEffect, useState } from "react";
import { RefreshButton, useRefresh, useRefreshEpoch } from "./refresh.js";
import type { ManagementAPI, WispOrganization } from "./managementAPI.js";
import { LimitRow, PasskeyOwned } from "./passkeyOwned.js";
import { PasskeysPanel } from "./passkeysPanel.js";
import { RecoveryKeyForm } from "./recoveryKeyForm.js";
import { Modal } from "./modal.js";
import { RotationForm } from "./rotationForm.js";
import { SettingRow } from "./settingRow.js";
import type { SignedConnection } from "./signedRequests.js";

type RecoveryState = "reading" | "set" | "unset";

export function EnrollmentKeyScreen({
  connection,
  api,
}: {
  connection: SignedConnection;
  api?: Pick<ManagementAPI, "requestHigherLimit">;
}) {
  const [recovery, setRecovery] = useState<RecoveryState>("reading");
  const [isTaken, setIsTaken] = useState(false);
  const [open, setOpen] = useState<"replace" | "recovery">();
  const [organization, setOrganization] = useState<WispOrganization>();
  const [owned, setOwned] = useState<{ organization: WispOrganization; isOnOneDevice: boolean }>();
  const epoch = useRefreshEpoch();
  const refresh = useRefresh();

  useEffect(() => {
    let live = true;
    if (!connection.readOrganization) {
      setRecovery("unset");
      return;
    }
    void connection.readOrganization().then(async (outcome) => {
      let isOnOneDevice = false;
      if (outcome.kind === "ok" && outcome.value.passkeyOwned) {
        const passkeys = await connection.listPasskeys?.();
        isOnOneDevice = passkeys?.kind === "ok" && passkeys.value.every((passkey) => !passkey.backedUp);
      }
      if (!live) {
        return;
      }
      if (outcome.kind === "ok" && outcome.value.passkeyOwned) {
        setOwned({ organization: outcome.value, isOnOneDevice });
        return;
      }
      setOwned(undefined);
      if (outcome.kind === "ok") {
        setOrganization(outcome.value);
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

  if (owned && api) {
    return <PasskeyOwned api={api} connection={connection} organization={owned.organization} isOnOneDevice={owned.isOnOneDevice} onChanged={refresh} onTaken={() => setIsTaken(true)} />;
  }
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
      {isTaken && (
        <p className="message" role="status">
          <strong>Your company now uses your own two key files.</strong> Your device still works for everyday changes. Keep enrollment-key.pem safe, and recovery-key.pem somewhere else.
        </p>
      )}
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
        {organization && api && <LimitRow api={api} organization={organization} onChanged={refresh} />}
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
