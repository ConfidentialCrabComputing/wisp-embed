import { useEffect, useState } from "react";
import type { EnrollmentSigner } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import { KeyFileInput, validOrganizationID } from "./keyFiles.js";
import type { WispOrganization } from "./managementAPI.js";
import { MethodTiles } from "./methodTiles.js";
import type { SignMethod } from "./methodTiles.js";
import { passkeySigner, passkeysSupported } from "./passkeyBrowser.js";
import type { SignedConnection, Signing } from "./signedRequests.js";

function OrganizationContext({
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
      <dl className="link-sheet">
        <div>
          <dt>Organization</dt>
          <dd>{known.name}</dd>
        </div>
        <div>
          <dt>Wisp Organization ID</dt>
          <dd>
            <code>{known.organizationID}</code>
          </dd>
        </div>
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
        The "Organization requested" step showed this ID when the Organization
        was created.
      </p>
    </>
  );
}

/*
 * The one way the Console asks how to sign: the Organization it signs for,
 * then a passkey or the key file. A passkey is offered only where passkey is
 * set and the browser supports it; it is chosen first when passkey is
 * "preferred" or the Organization has one. A fixed Organization ID hides the ID field; an
 * Organization the connection can read shows its name and ID; otherwise the
 * ID is typed. The key file field opens under the tiles with a height
 * animation, and a switch back to the passkey clears it.
 */
export function SignerFields({
  connection,
  keyLabel,
  fixedOrganizationID,
  passkey,
  onSigning,
}: {
  connection: SignedConnection;
  keyLabel: string;
  fixedOrganizationID?: string;
  passkey?: "offered" | "preferred";
  onSigning: (signing: Signing | undefined) => void;
}) {
  const offered = passkey !== undefined && passkeysSupported();
  let initialMethod: SignMethod = "keyFile";
  if (offered && passkey === "preferred") {
    initialMethod = "passkey";
  }
  const readable =
    fixedOrganizationID === undefined &&
    connection.readOrganization !== undefined;
  const [typedID, setTypedID] = useState("");
  const [method, setMethod] = useState<SignMethod>(initialMethod);
  const [signer, setSigner] = useState<EnrollmentSigner>();
  const [passkeyChoice] = useState(passkeySigner);
  const [known, setKnown] = useState<WispOrganization>();
  const [reading, setReading] = useState(readable);
  const [fileField, setFileField] = useState(0);

  function chosenID(
    text: string,
    readOrganization = known,
  ): string | undefined {
    if (fixedOrganizationID !== undefined) {
      return validOrganizationID(fixedOrganizationID);
    }
    if (readOrganization) {
      return validOrganizationID(readOrganization.organizationID);
    }
    return validOrganizationID(text);
  }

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

  useEffect(() => {
    if (!readable) {
      if (initialMethod === "passkey") {
        emit(chosenID(typedID), "passkey", undefined);
      }
      return;
    }
    let live = true;
    void connection.readOrganization?.().then((outcome) => {
      if (!live) {
        return;
      }
      setReading(false);
      let read: WispOrganization | undefined = undefined;
      if (
        outcome.kind === "ok" &&
        validOrganizationID(outcome.value.organizationID)
      ) {
        read = outcome.value;
        setKnown(read);
      }
      if (offered && (read?.hasPasskeys || initialMethod === "passkey")) {
        setMethod("passkey");
        emit(chosenID(typedID, read), "passkey", undefined);
      }
    });
    return () => {
      live = false;
    };
  }, []);

  if (reading) {
    return <p className="helper-text">Reading the Organization…</p>;
  }
  let keyTitle = keyLabel;
  if (keyLabel === "Enrollment key file") {
    keyTitle = "The enrollment key file";
  }
  return (
    <div className="signer-fields">
      {fixedOrganizationID === undefined && (
        <OrganizationContext
          known={known}
          value={typedID}
          onChange={(text) => {
            setTypedID(text);
            emit(chosenID(text), method, signer);
          }}
        />
      )}
      {offered && (
        <MethodTiles
          method={method}
          keyTitle={keyTitle}
          onChange={(next) => {
            if (next === "passkey") {
              setFileField(fileField + 1);
            }
            setSigner(undefined);
            setMethod(next);
            emit(chosenID(typedID), next, undefined);
          }}
        />
      )}
      <div
        className="signer-detail"
        data-open={method === "keyFile" || undefined}
        inert={method !== "keyFile"}
      >
        <div>
          <KeyFileInput
            key={fileField}
            label={keyLabel}
            onSigner={(next) => {
              setSigner(next);
              emit(chosenID(typedID), method, next);
            }}
          />
        </div>
      </div>
    </div>
  );
}
