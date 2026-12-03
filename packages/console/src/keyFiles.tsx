import { signedRequestFields } from "@usewisp/embed-protocol/enrollment";
import { useEffect, useRef, useState } from "react";
import { fingerprintOfPublicKey, readEnrollmentKey } from "./enrollmentKeys.js";
import type { EnrollmentSigner } from "./enrollmentKeys.js";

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
