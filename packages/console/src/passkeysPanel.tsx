import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import { useEffect, useState } from "react";
import { useOnRefresh } from "./refresh.js";
import { formatShortDateTime } from "./formatting.js";
import { Field } from "./formField.js";
import { SignerFields } from "./signerFields.js";
import { passkeysSupported } from "./passkeyBrowser.js";
import { Modal } from "./modal.js";
import { SettingRow } from "./settingRow.js";
import { registerPasskey, removePasskey } from "./signedPasskeys.js";
import { signedFailureMessage } from "./signedMessages.js";
import { keySigningOf } from "./signedRequests.js";
import type { KeySigning, SignedConnection } from "./signedRequests.js";

function kindOf(passkey: Passkey): string {
  if (passkey.backedUp) {
    return "Synced";
  }
  return "On one device";
}

function lastUseOf(passkey: Passkey): string {
  if (!passkey.lastUsedAt) {
    return "Never used";
  }
  return `Last used ${formatShortDateTime(passkey.lastUsedAt)}`;
}

function PasskeyRows({
  passkeys,
  signing,
  busy,
  onRemove,
}: {
  passkeys: Passkey[];
  signing: KeySigning | undefined;
  busy: boolean;
  onRemove: (passkey: Passkey) => void;
}) {
  if (passkeys.length === 0) {
    return <p className="passkey-empty">No passkey yet.</p>;
  }
  return (
    <ul className="passkey-list" aria-label="Registered passkeys">
      {passkeys.map((passkey) => (
        <li key={passkey.credentialID}>
          <span className="passkey-main">
            <span className="passkey-name" title={passkey.name}>
              {passkey.name}
            </span>
            <span className="passkey-meta">
              <span>{kindOf(passkey)}</span>
              <span>Added {formatShortDateTime(passkey.createdAt)}</span>
              <span>{lastUseOf(passkey)}</span>
            </span>
          </span>
          {signing && (
            <button
              className="danger-text"
              aria-label={`Remove ${passkey.name}`}
              disabled={busy}
              onClick={() => onRemove(passkey)}
            >
              Remove
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/*
 * The Organization's passkeys as a setting row. Its body lists them and adds
 * one; adding or removing one needs the enrollment key file: a passkey cannot
 * manage passkeys.
 */
export function PasskeysPanel({
  connection,
}: {
  connection: SignedConnection;
}) {
  const [passkeys, setPasskeys] = useState<Passkey[]>();
  const [managing, setManaging] = useState(false);
  const [signing, setSigning] = useState<KeySigning>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [failure, setFailure] = useState<string>();

  async function load(): Promise<void> {
    const listed = await connection.listPasskeys?.();
    if (listed?.kind === "ok") {
      setPasskeys(listed.value);
    }
  }

  useEffect(() => {
    void load();
  }, [connection]);
  useOnRefresh(() => void load());

  async function add(current: KeySigning): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    setMessage(undefined);
    const listed = await connection.listPasskeys?.();
    if (listed?.kind !== "ok") {
      setBusy(false);
      setFailure(
        "The passkeys could not be listed, so a new one could replace one of them. Try again.",
      );
      return;
    }
    setPasskeys(listed.value);
    const outcome = await registerPasskey(
      current,
      name.trim(),
      listed.value.map((passkey) => passkey.credentialID),
    );
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setName("");
    setMessage(`Added the passkey ${name.trim()}.`);
    await load();
  }

  async function remove(current: KeySigning, passkey: Passkey): Promise<void> {
    setBusy(true);
    setFailure(undefined);
    setMessage(undefined);
    const outcome = await removePasskey(current, passkey.credentialID);
    setBusy(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setMessage(`Removed the passkey ${passkey.name}.`);
    await load();
  }

  let count = "Reading…";
  if (passkeys) {
    count = `${passkeys.length} registered`;
  }
  return (
    <>
      <SettingRow
        title="Passkeys"
        description="Sign the Console link, Member approvals and key approvals without the key file."
        value={count}
        action="Manage"
        onAction={() => setManaging(true)}
      />
      {managing && (
        <Modal
          title="Manage passkeys"
          busy={busy}
          onClose={() => {
            setSigning(undefined);
            setManaging(false);
          }}
        >
          {passkeys && (
            <PasskeyRows
              passkeys={passkeys}
              signing={signing}
              busy={busy}
              onRemove={(passkey) => {
                if (signing) {
                  void remove(signing, passkey);
                }
              }}
            />
          )}
          <section className="modal-section" aria-label="Add a passkey">
            {!passkeysSupported() && (
              <p className="helper-text">
                This browser does not support passkeys.
              </p>
            )}
            <SignerFields
              connection={connection}
              keyLabel="Enrollment key file"
              onSigning={(next) => setSigning(keySigningOf(next))}
            />
            <Field label="Passkey name" error={undefined}>
              <input
                autoComplete="off"
                maxLength={80}
                placeholder="MacBook"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <p className="helper-text">
              Adding or removing a passkey needs the enrollment key file. Your
              browser or password manager keeps the passkey: this page never
              reads its private key, but it still chooses what the passkey
              signs.
            </p>
            {message && (
              <p className="message" role="status">
                {message}
              </p>
            )}
            {failure && (
              <p className="error" role="alert">
                {failure}
              </p>
            )}
            <div className="actions">
              <button
                className="cta-button"
                disabled={
                  !signing || busy || !name.trim() || !passkeysSupported()
                }
                onClick={() => {
                  if (signing) {
                    void add(signing);
                  }
                }}
              >
                Add a passkey
              </button>
            </div>
          </section>
        </Modal>
      )}
    </>
  );
}
