import { useState } from "react";
import type { FormEvent } from "react";
import { CopyID } from "./copyID.js";
import {
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  generateEnrollmentKey,
} from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { Field } from "./formField.js";
import { OneTimeSecret, SaveKeys, useGeneration } from "./keySaving.js";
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
  onCreated?: (organizationID: string) => void;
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
      onCreated?.(created.organizationID);
    }
    setCreated(undefined);
    generation.clear();
    onClose();
  }

  if (created) {
    return (
      <section
        className="key-form onboarding"
        aria-label="Organization requested"
      >
        <h2>Organization requested</h2>
        <p>Organization ID, for the Console and for organization.json:</p>
        <CopyID value={created.organizationID} />
        <p>
          Enrollment key fingerprint. Send it to Wisp over a channel you trust:
          Wisp compares it before it approves.
        </p>
        <CopyID value={created.fingerprint} />
        <OneTimeSecret
          intro="Your first API key. Copy it now into your backend's secret store: it is not shown again. It works once Wisp approves the Organization."
          secret={created.apiKey}
          onDone={done}
        />
        <p className="helper-text">
          Next, create a Clerk Organization with the Organization switcher and
          open it: the Console then lets you link it with enrollment-key.pem.
        </p>
      </section>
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
      <section className="key-form onboarding" aria-label="Save your keys">
        <h2>Save your keys</h2>
        <p className="helper-text">
          Your browser made two private keys. Wisp never receives them. Download
          both files now, before anything is sent.
        </p>
        <ul className="helper-text">
          <li>
            enrollment-key.pem approves API keys and Members. Keep it safe, on
            the machine you use for that.
          </li>
          <li>
            recovery-key.pem replaces a lost enrollment key. Store it offline,
            away from the enrollment key.
          </li>
        </ul>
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
          <button
            className="secondary-button"
            disabled={sending}
            onClick={done}
          >
            Cancel
          </button>
        </div>
      </section>
    );
  }

  return (
    <form
      className="key-form onboarding"
      aria-label="Create an Organization"
      onSubmit={(event) => void generate(event)}
    >
      <h2>Create an Organization</h2>
      <p className="helper-text">
        Your browser makes the Organization's keys and its first API key. Wisp
        approves the request, then the API key works.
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
        <button className="secondary-button" type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
