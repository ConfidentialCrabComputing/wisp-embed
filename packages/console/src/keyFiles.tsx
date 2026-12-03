import { signedRequestFields } from "@usewisp/embed-protocol/enrollment";
import { useEffect, useRef, useState } from "react";
import { fingerprintOfPublicKey, readEnrollmentKey } from "./enrollmentKeys.js";
import type { EnrollmentSigner } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import type { WispOrganization } from "./managementAPI.js";
import { passkeySigner, passkeysSupported } from "./passkeyBrowser.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

export function KeyFileInput({
  label,
  onSigner,
}: {
  label: string;
  onSigner: (signer: EnrollmentSigner | undefined) => void;
}) {
  const [fileName, setFileName] = useState("No file chosen");
  const [fingerprint, setFingerprint] = useState<string>();
  const [error, setError] = useState<string>();
  const selection = useRef(0);

  useEffect(
    () => () => {
      selection.current += 1;
    },
    [],
  );

  async function choose(file: File | undefined): Promise<void> {
    selection.current += 1;
    const token = selection.current;
    setFingerprint(undefined);
    setError(undefined);
    onSigner(undefined);
    if (!file) {
      setFileName("No file chosen");
      return;
    }
    setFileName(file.name);
    const text = await file.text();
    if (token !== selection.current) {
      return;
    }
    const signer = await readEnrollmentKey(text);
    if (token !== selection.current) {
      return;
    }
    if (!signer) {
      setError("This file is not an Ed25519 private key in PEM format.");
      return;
    }
    const fingerprint = await fingerprintOfPublicKey(signer.publicKey);
    if (token !== selection.current) {
      return;
    }
    setFingerprint(fingerprint);
    onSigner(signer);
  }

  return (
    <div className="key-file">
      <span className="upload-label">{label}</span>
      <label className="file-input">
        <input
          type="file"
          aria-label={label}
          accept=".pem"
          onChange={(event) => void choose(event.target.files?.[0])}
        />
        <span className="outline-button">Choose file</span>
        <span>{fileName}</span>
      </label>
      {fingerprint && (
        <p className="helper-text">
          Key fingerprint: <code>{fingerprint}</code>
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function OrganizationIDField({
  known,
  value,
  onChange,
}: {
  known: WispOrganization | undefined;
  value: string;
  onChange: (value: string) => void;
}) {
  if (known) {
    return (
      <dl className="key-facts">
        <dt>Organization</dt>
        <dd>{known.name}</dd>
        <dt>Wisp Organization ID</dt>
        <dd>
          <code>{known.organizationID}</code>
        </dd>
      </dl>
    );
  }
  return (
    <>
      <Field label="Wisp Organization ID" error={undefined}>
        <input
          autoComplete="off"
          placeholder="0f8fad5b-d9cb-469f-a165-70867728950e"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
      <p className="helper-text">
        The "Organization requested" screen showed this ID when the
        Organization was created.
      </p>
    </>
  );
}

export function validOrganizationID(text: unknown): string | undefined {
  if (typeof text !== "string") {
    return undefined;
  }
  const lowercase = text.trim().toLowerCase();
  if (!signedRequestFields.organizationID.safeParse(lowercase).success) {
    return undefined;
  }
  return lowercase;
}

type SignMethod = "passkey" | "keyFile";

function SignMethodChoice({
  method,
  onChange,
}: {
  method: SignMethod;
  onChange: (method: SignMethod) => void;
}) {
  return (
    <fieldset className="key-reach">
      <legend>Sign with</legend>
      <label>
        <input
          type="radio"
          name="sign-method"
          checked={method === "passkey"}
          onChange={() => onChange("passkey")}
        />
        A passkey
      </label>
      <label>
        <input
          type="radio"
          name="sign-method"
          checked={method === "keyFile"}
          onChange={() => onChange("keyFile")}
        />
        The enrollment key file
      </label>
    </fieldset>
  );
}

/*
 * Asks for the Wisp Organization ID and how to sign: the key file, or, where
 * passkey is "offered" and the browser supports it, a passkey of this
 * Organization, chosen first when the Organization read says it has one.
 * When the connection can read the Organization (an approved Member), the ID
 * is shown read-only with its name; when it cannot, or the read fails, the
 * field is editable.
 */
export function SignerFields({
  connection,
  keyLabel,
  initialOrganizationID = "",
  passkey,
  onSigning,
}: {
  connection: SignedConnection;
  keyLabel: string;
  initialOrganizationID?: string;
  passkey?: "offered";
  onSigning: (signing: Signing | undefined) => void;
}) {
  const offered = passkey === "offered" && passkeysSupported();
  const [organizationID, setOrganizationID] = useState(initialOrganizationID);
  const [method, setMethod] = useState<SignMethod>("keyFile");
  const [signer, setSigner] = useState<EnrollmentSigner>();
  const [passkeyChoice] = useState(passkeySigner);
  const [known, setKnown] = useState<WispOrganization>();
  const [reading, setReading] = useState(
    connection.readOrganization !== undefined,
  );

  function emit(
    id: string | undefined,
    nextMethod: SignMethod,
    nextSigner: EnrollmentSigner | undefined,
  ): void {
    let current: Signing["signer"] | undefined = nextSigner;
    if (nextMethod === "passkey") {
      current = passkeyChoice;
    }
    if (!id || !current) {
      onSigning(undefined);
      return;
    }
    onSigning({ connection, signer: current, organizationID: id });
  }

  function chosenID(text: string, readOrganization = known): string | undefined {
    if (readOrganization) {
      return validOrganizationID(readOrganization.organizationID);
    }
    return validOrganizationID(text);
  }

  useEffect(() => {
    let live = true;
    void connection.readOrganization?.().then((outcome) => {
      if (!live) {
        return;
      }
      setReading(false);
      if (outcome.kind === "ok" && validOrganizationID(outcome.value.organizationID)) {
        setKnown(outcome.value);
        if (offered && outcome.value.hasPasskeys) {
          setMethod("passkey");
          emit(chosenID(organizationID, outcome.value), "passkey", undefined);
        }
      }
    });
    return () => {
      live = false;
    };
  }, []);

  if (reading) {
    return <p className="helper-text">Reading the Organization…</p>;
  }
  return (
    <div className="key-signer">
      <OrganizationIDField
        known={known}
        value={organizationID}
        onChange={(text) => {
          setOrganizationID(text);
          emit(chosenID(text), method, signer);
        }}
      />
      {offered && (
        <SignMethodChoice
          method={method}
          onChange={(next) => {
            setSigner(undefined);
            setMethod(next);
            emit(chosenID(organizationID), next, undefined);
          }}
        />
      )}
      {method === "passkey" && (
        <p className="helper-text">
          Your browser asks for a passkey of this Organization when you
          confirm. The holder of the enrollment key adds passkeys in the
          Enrollment key screen.
        </p>
      )}
      {method === "keyFile" && (
        <KeyFileInput
          label={keyLabel}
          onSigner={(next) => {
            setSigner(next);
            emit(chosenID(organizationID), method, next);
          }}
        />
      )}
    </div>
  );
}
