import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import { useEffect, useState } from "react";
import { formatDateTime } from "./formatting.js";
import { Field } from "./formField.js";
import { SignerFields } from "./keyFiles.js";
import { passkeysSupported } from "./passkeyBrowser.js";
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
    return <p className="helper-text">No passkey yet.</p>;
  }
  return (
    <div className="table-wrap">
      <table aria-label="Passkeys">
        <thead>
          <tr>
            <th>Name</th>
            <th>Kind</th>
            <th>Added</th>
            <th>Last used</th>
            <th>
              <span className="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {passkeys.map((passkey) => (
            <tr key={passkey.credentialID}>
              <td>{passkey.name}</td>
              <td>{kindOf(passkey)}</td>
              <td>{formatDateTime(passkey.createdAt)}</td>
              <td>
                {(passkey.lastUsedAt && formatDateTime(passkey.lastUsedAt)) ||
                  "Never"}
              </td>
              <td>
                {signing && (
                  <button
                    className="quiet"
                    aria-label={`Remove ${passkey.name}`}
                    disabled={busy}
                    onClick={() => onRemove(passkey)}
                  >
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/*
 * Lists the Organization's passkeys. Adding or removing one needs the
 * enrollment key file: a passkey cannot manage passkeys.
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

  return (
    <section className="key-form onboarding" aria-label="Passkeys">
      <h2>Passkeys</h2>
      <p className="helper-text">
        A passkey signs the Console link, Member approvals and key approvals
        without the key file. Only the enrollment key file adds or removes a
        passkey, replaces the enrollment key or sets the recovery key. Your
        browser and its passkey provider keep the passkey: this page never reads
        its private key, but it still chooses what the passkey signs.
      </p>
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
      {!managing && (
        <div className="actions">
          <button
            className="secondary-button"
            onClick={() => setManaging(true)}
          >
            Add or remove passkeys
          </button>
        </div>
      )}
      {managing && !passkeysSupported() && (
        <p className="helper-text">This browser does not support passkeys.</p>
      )}
      {managing && (
        <>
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
        </>
      )}
    </section>
  );
}
