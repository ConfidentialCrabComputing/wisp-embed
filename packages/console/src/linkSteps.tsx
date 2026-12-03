import { useState } from "react";
import { Field } from "./formField.js";
import { validOrganizationID } from "./keyFiles.js";
import { signedFailureMessage } from "./signedMessages.js";
import { linkConsole } from "./signedRequests.js";
import type { SignedConnection, Signing } from "./signedRequests.js";
import { SignerFields } from "./signerFields.js";
import { WizardFrame } from "./wizardFrame.js";

const steps = ["Organization", "Sign", "Confirm"];

/*
 * Links an existing Wisp Organization in three steps: its ID, how to sign
 * (one of its passkeys or its enrollment key file), then the IDs to check
 * before the signed link. Back goes one step back, or to the choice.
 */
export function LinkSteps({
  connection,
  clerkOrganizationID,
  memberUserID,
  onLinked,
  onBack,
}: {
  connection: SignedConnection;
  clerkOrganizationID: string;
  memberUserID: string;
  onLinked: () => void;
  onBack: () => void;
}) {
  const [step, setStep] = useState(0);
  const [idText, setIDText] = useState("");
  const [signing, setSigning] = useState<Signing>();
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string>();
  const organizationID = validOrganizationID(idText);

  async function link(): Promise<void> {
    if (!signing) {
      return;
    }
    setSending(true);
    setFailure(undefined);
    const outcome = await linkConsole(signing, {
      clerkOrganizationID,
      memberUserID,
    });
    setSending(false);
    if (outcome.kind !== "ok") {
      setFailure(signedFailureMessage(outcome));
      return;
    }
    onLinked();
  }

  function back(): void {
    if (step === 0) {
      onBack();
      return;
    }
    setFailure(undefined);
    setSigning(undefined);
    setStep(step - 1);
  }

  let label = "Link and approve me";
  if (sending) {
    label = "Linking…";
  }
  return (
    <WizardFrame
      step={step}
      steps={steps}
      onBack={(!sending && back) || undefined}
    >
      {step === 0 && (
        <section className="wizard-stage" aria-label="Which Wisp Organization">
          <h2>Which Wisp Organization?</h2>
          <Field label="Wisp Organization ID" error={undefined}>
            <input
              autoComplete="off"
              placeholder="40691616-cd1b-410c-8240-4e5c96afd6f0"
              value={idText}
              onChange={(event) => setIDText(event.target.value)}
            />
          </Field>
          <p className="helper-text">
            The &quot;Organization requested&quot; step showed it when the
            Organization was created.
          </p>
          <div className="actions">
            <button
              className="cta-button"
              disabled={!organizationID}
              onClick={() => setStep(1)}
            >
              Continue
            </button>
          </div>
        </section>
      )}
      {step === 1 && (
        <section className="wizard-stage" aria-label="Sign the link">
          <h2>Sign the link</h2>
          <SignerFields
            connection={connection}
            keyLabel="Enrollment key file"
            fixedOrganizationID={organizationID}
            passkey="offered"
            onSigning={setSigning}
          />
          <div className="actions">
            <button
              className="cta-button"
              disabled={!signing}
              onClick={() => setStep(2)}
            >
              Continue
            </button>
          </div>
        </section>
      )}
      {step === 2 && (
        <section className="wizard-stage" aria-label="Check and link">
          <h2>Check and link</h2>
          <p className="helper-text">
            This links the Clerk Organization and approves you as its first
            Member.
          </p>
          <dl className="link-sheet">
            <div>
              <dt>Wisp Organization</dt>
              <dd>
                <code>{organizationID}</code>
              </dd>
            </div>
            <div>
              <dt>Clerk Organization</dt>
              <dd>
                <code>{clerkOrganizationID}</code>
              </dd>
            </div>
            <div>
              <dt>First Member (you)</dt>
              <dd>
                <code>{memberUserID}</code>
              </dd>
            </div>
          </dl>
          <p className="helper-text">
            Link only if these IDs are yours. The link replaces any former link
            and its approved Members.
          </p>
          {failure && (
            <p className="error" role="alert">
              {failure}
            </p>
          )}
          <div className="actions">
            <button
              className="cta-button"
              disabled={sending}
              onClick={() => void link()}
            >
              {label}
            </button>
          </div>
        </section>
      )}
    </WizardFrame>
  );
}
