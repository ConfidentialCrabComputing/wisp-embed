import { useState } from "react";
import type { FormEvent } from "react";
import { Field } from "./formField.js";
import type { Outcome } from "./managementAPI.js";
import type { OperatorAPI, OperatorOrganization } from "./operatorAPI.js";
import { operatorRefusal, tokenLimitError } from "./operatorMessages.js";

export interface OperatorOrganizationEditorProps {
  api: OperatorAPI;
  organization: OperatorOrganization;
  onChanged: (message: string) => void;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
}

function failureOf<T>(outcome: Outcome<T>): string {
  if (outcome.kind === "invalid") {
    return outcome.issues.map((issue) => issue.message).join(" ");
  }
  if (outcome.kind === "refused") {
    return operatorRefusal(outcome);
  }
  return "The service did not save the change.";
}

export function OperatorOrganizationEditor({
  api,
  organization,
  onChanged,
  onSaving,
  onClose,
}: OperatorOrganizationEditorProps) {
  const [limit, setLimit] = useState(String(organization.monthlyTokenLimit));
  const [limitError, setLimitError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const { name, organizationID } = organization;

  function markSaving(value: boolean): void {
    setSaving(value);
    onSaving(value);
  }

  async function saveLimit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const found = tokenLimitError(limit);
    setLimitError(found);
    if (found || saving) {
      return;
    }
    markSaving(true);
    const outcome = await api.setMonthlyTokenLimit(
      organizationID,
      Number(limit),
    );
    markSaving(false);
    if (outcome.kind === "ok") {
      onChanged(
        `The monthly limit of ${name} is now ${outcome.value.monthlyTokenLimit} tokens.`,
      );
      return;
    }
    if (outcome.kind === "unknown") {
      onChanged(
        `We could not confirm the new limit of ${name}. The list was reloaded: check it.`,
      );
      return;
    }
    setLimitError(failureOf(outcome));
  }

  return (
    <div className="operator-editor" role="group" aria-label={`Edit ${name}`}>
      <form onSubmit={(event) => void saveLimit(event)}>
        <Field label="Monthly token limit" error={limitError}>
          <input
            inputMode="numeric"
            value={limit}
            onChange={(event) => setLimit(event.target.value)}
          />
        </Field>
        <button className="secondary-button" type="submit" disabled={saving}>
          Save limit
        </button>
      </form>
      <button className="quiet" disabled={saving} onClick={onClose}>
        Close
      </button>
    </div>
  );
}
