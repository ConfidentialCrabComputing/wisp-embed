import { maxEnrollmentNameLength } from "@usewisp/embed-protocol/enrollment";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  generateEnrollmentKey,
} from "./enrollmentKeys.js";
import type { GeneratedKey } from "./enrollmentKeys.js";
import { useConnecting } from "./connectRequest.js";
import { Field } from "./formField.js";
import { SaveKeys, useGeneration } from "./keySaving.js";
import type { CreatedOrganization } from "./createdTimeline.js";
import { OnboardingPasskey } from "./onboardingPasskey.js";
import { RequestSentSheet } from "./requestSentSheet.js";
import { WizardFrame } from "./wizardFrame.js";
import { signedFailureMessage } from "./signedMessages.js";
import { linkConsole, requestOrganization } from "./signedRequests.js";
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

const namedSteps = ["Name", "Keys", "Passkey", "API key"];
const connectingSteps = ["Name", "Key files", "Fingerprint", "Sent"];

interface Created extends RequestedOrganization {
  fingerprint: string;
  name: string;
  linked: boolean;
  clerkOrganizationID: string | undefined;
  enrollment: GeneratedKey;
}

export interface LinkTarget {
  clerkOrganizationID: string;
  memberUserID: string;
}

const linkTargetFailure =
  "The Organization could not be created. Check your connection and try again.";

/*
 * The creation wizard. With fixedName, the Organization takes that name and
 * the wizard starts at the keys, so it skips the Name step. With link, the
 * wizard asks for the Clerk Organization (which may create it) before the
 * request, keeps it for Try again, and the enrollment key still in memory
 * links the new Organization to it right after the request; a failed link is
 * left to the user.
 */
export function CreateOrganization({
  connection,
  fixedName,
  link,
  onClose,
  onCreated,
  onLeft,
}: {
  connection: SignedConnection;
  fixedName?: string;
  link?: (name: string) => Promise<LinkTarget>;
  onClose: () => void;
  onCreated?: (created: CreatedOrganization) => void;
  /** Back after link made a Clerk Organization but the request failed. */
  onLeft?: (target: LinkTarget) => void;
}) {
  const connecting = useConnecting();
  const [name, setName] = useState(
    connecting?.siteName.slice(0, maxEnrollmentNameLength) ?? "",
  );
  const [nameError, setNameError] = useState<string>();
  const generation = useGeneration<OrganizationKeys>();
  const keys = generation.current;
  const [sending, setSending] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [created, setCreated] = useState<Created>();
  const [passkeyAdded, setPasskeyAdded] = useState<boolean>();
  const linkTarget = useRef<LinkTarget>(undefined);
  let steps = namedSteps;
  let nameText =
    "Your browser makes the Organization's keys and its first API key. Wisp approves the request, then the API key works.";
  let keysText =
    "Your browser made two private keys. Wisp never receives them. Download both files now, before anything is sent.";
  if (connecting) {
    steps = connectingSteps;
    nameText =
      "Write the name of your company or of your shop. You can keep this one.";
    keysText =
      "They prove that it is you. This computer made them, and Wisp never receives them, so nobody can send you a copy.";
  }
  let firstStep = 0;
  if (fixedName !== undefined) {
    steps = steps.slice(1);
    firstStep = 1;
  }

  async function makeKeys(chosen: string): Promise<void> {
    await generation.generate(async () => ({
      name: chosen,
      enrollment: await generateEnrollmentKey(),
      recovery: await generateEnrollmentKey(),
      apiKeySecret: generateAPIKeySecret(),
    }));
  }

  useEffect(() => {
    if (fixedName !== undefined) {
      void makeKeys(fixedName.trim().slice(0, maxEnrollmentNameLength));
    }
  }, []);

  async function generate(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (name.trim().length === 0) {
      setNameError("Write the name of your company or product.");
      return;
    }
    setNameError(undefined);
    await makeKeys(name.trim());
  }

  async function send(values: OrganizationKeys): Promise<void> {
    setSending(true);
    setFailure(undefined);
    setAttempted(true);
    if (link && !linkTarget.current) {
      try {
        linkTarget.current = await link(values.name);
      } catch {
        setSending(false);
        setFailure(linkTargetFailure);
        return;
      }
    }
    const target = linkTarget.current;
    const outcome = await requestOrganization(connection, {
      name: values.name,
      enrollment: values.enrollment,
      recoveryPublicKey: values.recovery.publicKey,
      apiKeySecret: values.apiKeySecret,
    });
    if (outcome.kind !== "ok") {
      setSending(false);
      setFailure(signedFailureMessage(outcome));
      return;
    }
    let linked = false;
    if (target) {
      const linkOutcome = await linkConsole(
        {
          connection,
          signer: values.enrollment,
          organizationID: outcome.value.organizationID,
        },
        target,
      );
      linked = linkOutcome.kind === "ok";
    }
    setSending(false);
    setCreated({
      ...outcome.value,
      fingerprint: await fingerprintOfPublicKey(values.enrollment.publicKey),
      enrollment: values.enrollment,
      name: values.name,
      linked,
      clerkOrganizationID: target?.clerkOrganizationID,
    });
  }

  function done(): void {
    if (created) {
      onCreated?.({
        organizationID: created.organizationID,
        name: created.name,
        passkey: passkeyAdded === true,
        linked: created.linked,
        clerkOrganizationID: created.clerkOrganizationID,
      });
    } else if (linkTarget.current) {
      onLeft?.(linkTarget.current);
    }
    setCreated(undefined);
    setPasskeyAdded(undefined);
    generation.clear();
    onClose();
  }

  if (created && passkeyAdded === undefined) {
    return (
      <WizardFrame steps={steps} step={2 - firstStep} onBack={undefined}>
        <OnboardingPasskey
          connection={connection}
          organizationID={created.organizationID}
          enrollment={created.enrollment}
          onDone={setPasskeyAdded}
        />
      </WizardFrame>
    );
  }

  if (created) {
    return (
      <WizardFrame steps={steps} step={3 - firstStep} onBack={undefined}>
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
      <WizardFrame
        steps={steps}
        step={1 - firstStep}
        onBack={(!sending && done) || undefined}
      >
        <section className="wizard-stage" aria-label="Save your keys">
          <h2>{(connecting && "Download your two key files") || "Save your keys"}</h2>
          <p className="helper-text">{keysText}</p>
          <SaveKeys
            generationID={keys.generationID}
            files={[
              {
                fileName: "enrollment-key.pem",
                pem: keys.value.enrollment.pem,
              },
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

  if (fixedName !== undefined) {
    return (
      <WizardFrame steps={steps} step={0} onBack={onClose}>
        <p className="helper-text">Making your keys…</p>
      </WizardFrame>
    );
  }

  return (
    <WizardFrame steps={steps} step={0} onBack={onClose}>
      <form
        className="wizard-stage"
        aria-label="Create an Organization"
        onSubmit={(event) => void generate(event)}
      >
        <h2>Name your Organization</h2>
        <p className="helper-text">{nameText}</p>
        <Field label="Organization name" error={nameError}>
          <input
            autoComplete="off"
            maxLength={maxEnrollmentNameLength}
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
            {(connecting && "Make my key files") || "Generate keys"}
          </button>
        </div>
      </form>
    </WizardFrame>
  );
}
