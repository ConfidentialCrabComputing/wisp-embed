import { useState } from "react";
import type { FormEvent } from "react";
import {
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  generateEnrollmentKey,
} from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import { SaveKeys, useGeneration } from "./keySaving.js";
import { RequestSentSheet } from "./requestSentSheet.js";
import { WizardFrame } from "./wizardFrame.js";
import { signedFailureMessage } from "./signedMessages.js";
import { requestOrganization } from "./signedRequests.js";
import type {
  RequestedOrganization,
  SignedConnection,
} from "./signedRequests.js";

interface OrganizationKeys {
  name: string;
  enrollment: GeneratedKey;
  recovery: GeneratedKey;
  apiKeySecret: string;
}

interface Created extends RequestedOrganization {
  fingerprint: string;
}

export function CreateOrganization({
  connection,
  onClose,
  onCreated,
}: {
  connection: SignedConnection;
  onClose: () => void;
  onCreated?: (organizationID: string, name: string) => void;
}) {
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string>();
  const generation = useGeneration<OrganizationKeys>();
  const keys = generation.current;
  const [sending, setSending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [created, setCreated] = useState<Created>();

  async function generate(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (name.trim().length === 0) {
      setNameError("Write the name of your company or product.");
      return;
    }
    setNameError(undefined);
    await generation.generate(async () => ({
      name: name.trim(),
      enrollment: await generateEnrollmentKey(),
      recovery: await generateEnrollmentKey(),
      apiKeySecret: generateAPIKeySecret(),
    }));
  }

  async function send(values: OrganizationKeys): Promise<void> {
    setSending(true);
    setFailure(undefined);
    setAttempted(true);
    const outcome = await requestOrganization(connection, {
      name: values.name,
      enrollment: values.enrollment,
      recoveryPublicKey: values.recovery.publicKey,
      apiKeySecret: values.apiKeySecret,
    });
    setSending(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    setCreated({
      ...outcome.value,
      fingerprint: await fingerprintOfPublicKey(values.enrollment.publicKey),
    });
  }

  function done(): void {
    if (created) {
      onCreated?.(created.organizationID, name.trim());
    }
    setCreated(undefined);
    generation.clear();
    onClose();
  }

  if (created) {
    return (
      <WizardFrame step={2} onBack={undefined}>
        <RequestSentSheet
          organizationID={created.organizationID}
          fingerprint={created.fingerprint}
          apiKey={created.apiKey}
          onContinue={done}
        />
      </WizardFrame>
    );
  }

  if (keys) {
    let label = "Send the request";
    if (attempted) {
      label = "Try again";
    }
    if (sending) {
      label = "Sending…";
    }
    return (
      <WizardFrame step={1} onBack={(!sending && done) || undefined}>
        <section className="wizard-stage" aria-label="Save your keys">
          <h2>Save your keys</h2>
          <p className="helper-text">
            Your browser made two private keys. Wisp never receives them.
            Download both files now, before anything is sent.
          </p>
          <SaveKeys
            generationID={keys.generationID}
            files={[
              { fileName: "enrollment-key.pem", pem: keys.value.enrollment.pem },
              { fileName: "recovery-key.pem", pem: keys.value.recovery.pem },
            ]}
            confirmation="I saved both files"
            saved={generation.saved}
            onSavedChange={generation.setSaved}
          />
          {failure && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
          <div className="actions">
            <button
              className="cta-button"
              disabled={!generation.saved || sending}
              onClick={() => void send(keys.value)}
            >
              {label}
            </button>
          </div>
        </section>
      </WizardFrame>
    );
  }

  return (
    <WizardFrame step={0} onBack={onClose}>
      <form
        className="wizard-stage"
        aria-label="Create an Organization"
        onSubmit={(event) => void generate(event)}
      >
        <h2>Name your Organization</h2>
        <p className="helper-text">
          Your browser makes the Organization's keys and its first API key.
          Wisp approves the request, then the API key works.
        </p>
        <Field label="Organization name" error={nameError}>
          <input
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <div className="actions">
          <button
            className="cta-button"
            type="submit"
            disabled={generation.generating}
          >
            Generate keys
          </button>
        </div>
      </form>
    </WizardFrame>
  );
}
