import { useState } from "react";
import type { FormEvent } from "react";
import { Field } from "./formField.js";
import type {
  CreatedOrganization,
  OperatorAPI,
  OrganizationRequest,
} from "./operatorAPI.js";
import {
  clerkOrganizationError,
  enrollmentKeyError,
  fieldErrors,
  operatorRefusal,
  tokenLimitError,
} from "./operatorMessages.js";
import type { OrganizationErrors } from "./operatorMessages.js";

export const uncertainCreation =
  "We could not confirm whether the Organization was created. The list was reloaded: check it before you create the Organization again.";
export const unreloadedCreation =
  "We could not confirm whether the Organization was created, and the list could not be reloaded. Create Organization reloads the list first and sends nothing.";

interface Draft {
  name: string;
  monthlyTokenLimit: string;
  enrollmentPublicKey: string;
  clerkOrganizationID: string;
}

const emptyDraft: Draft = {
  name: "",
  monthlyTokenLimit: "",
  enrollmentPublicKey: "",
  clerkOrganizationID: "",
};

function draftErrors(draft: Draft): OrganizationErrors {
  const errors: OrganizationErrors = {
    monthlyTokenLimit: tokenLimitError(draft.monthlyTokenLimit),
    enrollmentPublicKey: enrollmentKeyError(draft.enrollmentPublicKey),
  };
  if (draft.name.trim().length === 0) {
    errors.name = "Write the Organization's name.";
  }
  if (draft.clerkOrganizationID.trim().length > 0) {
    errors.clerkOrganizationID = clerkOrganizationError(
      draft.clerkOrganizationID,
    );
  }
  return errors;
}

const conflictFields: Record<string, keyof OrganizationErrors> = {
  clerkOrganizationAlreadyLinked: "clerkOrganizationID",
  operatorOrganization: "clerkOrganizationID",
};

export interface OperatorCreateFormProps {
  api: OperatorAPI;
  onCreated: (created: CreatedOrganization) => void;
  onUncertain: () => Promise<boolean>;
}

export function OperatorCreateForm({
  api,
  onCreated,
  onUncertain,
}: OperatorCreateFormProps) {
  const [draft, setDraft] = useState(emptyDraft);
  const [errors, setErrors] = useState<OrganizationErrors>({});
  const [failure, setFailure] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);

  function edit(field: keyof Draft, value: string): void {
    setDraft({ ...draft, [field]: value });
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (creating) {
      return;
    }
    if (unconfirmed) {
      setCreating(true);
      await reconcile();
      setCreating(false);
      return;
    }
    setFailure(undefined);
    const found = draftErrors(draft);
    setErrors(found);
    if (Object.values(found).some(Boolean)) {
      return;
    }
    setCreating(true);
    const request: OrganizationRequest = {
      name: draft.name.trim(),
      monthlyTokenLimit: Number(draft.monthlyTokenLimit),
      enrollmentPublicKey: draft.enrollmentPublicKey.trim(),
    };
    const clerkOrganizationID = draft.clerkOrganizationID.trim();
    if (clerkOrganizationID) {
      request.clerkOrganizationID = clerkOrganizationID;
    }
    const outcome = await api.createOrganization(request);
    if (outcome.kind === "unknown") {
      await reconcile();
      setCreating(false);
      return;
    }
    setCreating(false);
    if (outcome.kind === "ok") {
      setDraft(emptyDraft);
      onCreated(outcome.value);
      return;
    }
    if (outcome.kind === "invalid") {
      setErrors(fieldErrors(outcome.issues));
      return;
    }
    if (outcome.kind === "refused") {
      const field = conflictFields[outcome.error];
      if (field) {
        setErrors({ [field]: operatorRefusal(outcome) });
        return;
      }
      setFailure(operatorRefusal(outcome));
      return;
    }
  }

  async function reconcile(): Promise<void> {
    const reloaded = await onUncertain();
    setUnconfirmed(!reloaded);
    if (reloaded) {
      setFailure(uncertainCreation);
      return;
    }
    setFailure(unreloadedCreation);
  }

  let label = "Create Organization";
  if (creating) {
    label = "Creating…";
  }
  return (
    <form
      className="operator-form"
      aria-label="New Organization"
      onSubmit={(event) => void submit(event)}
    >
      <h2>New Organization</h2>
      <p className="helper-text">
        The Organization's backend runs generateEnrollmentKeyPair() and sends
        you its public key. Wisp never receives an API key.
      </p>
      <Field label="Name" error={errors.name}>
        <input
          value={draft.name}
          onChange={(event) => edit("name", event.target.value)}
        />
      </Field>
      <Field label="Monthly token limit" error={errors.monthlyTokenLimit}>
        <input
          inputMode="numeric"
          value={draft.monthlyTokenLimit}
          onChange={(event) => edit("monthlyTokenLimit", event.target.value)}
        />
      </Field>
      <Field label="Enrollment public key" error={errors.enrollmentPublicKey}>
        <input
          spellCheck={false}
          value={draft.enrollmentPublicKey}
          onChange={(event) => edit("enrollmentPublicKey", event.target.value)}
        />
      </Field>
      <Field
        label="Clerk Organization ID (optional)"
        error={errors.clerkOrganizationID}
      >
        <input
          spellCheck={false}
          placeholder="org_…"
          value={draft.clerkOrganizationID}
          onChange={(event) =>
            edit("clerkOrganizationID", event.target.value)
          }
        />
      </Field>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <button className="cta-button" type="submit" disabled={creating}>
        {label}
      </button>
    </form>
  );
}
