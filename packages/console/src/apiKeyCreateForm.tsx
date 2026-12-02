import { useState } from "react";
import type { FormEvent } from "react";
import type { AssistantLookup } from "./assistantLookup.js";
import { Field } from "./formField.js";
import type { CreatedAPIKey, ManagementAPI } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export const memberKeyCreationDisabled =
  "Key creation in the Console is off for this Organization. Your backend can turn it on, or ask your developers for a key.";
export const uncertainKeyCreation =
  "We could not confirm whether the key was created. The list was reloaded: check it, and revoke a key you do not recognize.";

export interface APIKeyCreateFormProps {
  api: ManagementAPI;
  lookup: AssistantLookup;
  onCreated: (created: CreatedAPIKey) => void;
  onUncertain: () => void;
  onCancel: () => void;
}

function assistantChoices(lookup: AssistantLookup): [string, string][] {
  if (lookup.kind !== "loaded") {
    return [];
  }
  return [...lookup.names.entries()];
}

function reachNote(lookup: AssistantLookup): string | undefined {
  if (lookup.kind === "loading") {
    return "Loading the Assistants…";
  }
  if (lookup.kind === "failed") {
    return "The Assistants could not be loaded. Open API keys again to retry, or give the key every Assistant.";
  }
  if (lookup.names.size === 0) {
    return "This Organization has no Assistant yet.";
  }
  return undefined;
}

export function APIKeyCreateForm({
  api,
  lookup,
  onCreated,
  onUncertain,
  onCancel,
}: APIKeyCreateFormProps) {
  const [name, setName] = useState("");
  const [allAssistants, setAllAssistants] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [nameError, setNameError] = useState<string>();
  const [reachError, setReachError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [creating, setCreating] = useState(false);

  function toggle(assistantID: string): void {
    if (chosen.includes(assistantID)) {
      setChosen(chosen.filter((entry) => entry !== assistantID));
      return;
    }
    setChosen([...chosen, assistantID]);
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (creating) {
      return;
    }
    setFailure(undefined);
    setNameError(undefined);
    setReachError(undefined);
    if (name.trim().length === 0) {
      setNameError("Write a name that says where the key is used.");
      return;
    }
    if (!allAssistants && chosen.length === 0) {
      setReachError("Choose at least one Assistant.");
      return;
    }
    let assistantIDs: string[] | null = null;
    if (!allAssistants) {
      assistantIDs = chosen;
    }
    setCreating(true);
    const outcome = await api.createAPIKey({ name: name.trim(), assistantIDs });
    setCreating(false);
    if (outcome.kind === "ok") {
      onCreated(outcome.value);
      return;
    }
    if (outcome.kind === "invalid") {
      setFailure(outcome.issues.map((issue) => issue.message).join(" "));
      return;
    }
    if (outcome.kind === "refused" && outcome.error === "memberKeyCreationDisabled") {
      setFailure(memberKeyCreationDisabled);
      return;
    }
    if (outcome.kind === "refused") {
      setFailure(refusalMessage(outcome));
      return;
    }
    setFailure(uncertainKeyCreation);
    onUncertain();
  }

  const note = reachNote(lookup);
  let label = "Create key";
  if (creating) {
    label = "Creating…";
  }
  return (
    <form
      className="key-form"
      aria-label="New API key"
      onSubmit={(event) => void submit(event)}
    >
      <Field label="Name" error={nameError}>
        <input
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <fieldset className="key-reach">
        <legend>Reach</legend>
        <label>
          <input
            type="radio"
            name="reach"
            value="all"
            checked={allAssistants}
            onChange={() => setAllAssistants(true)}
          />
          All Assistants
        </label>
        <label>
          <input
            type="radio"
            name="reach"
            value="some"
            checked={!allAssistants}
            onChange={() => setAllAssistants(false)}
          />
          Some Assistants
        </label>
        {!allAssistants &&
          assistantChoices(lookup).map(([assistantID, assistantName]) => (
            <label key={assistantID} className="key-assistant">
              <input
                type="checkbox"
                checked={chosen.includes(assistantID)}
                onChange={() => toggle(assistantID)}
              />
              {assistantName}
            </label>
          ))}
        {!allAssistants && note && <p className="helper-text">{note}</p>}
        {reachError && (
          <span className="field-error" role="alert">
            {reachError}
          </span>
        )}
      </fieldset>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
      <div className="actions">
        <button className="cta-button" type="submit" disabled={creating}>
          {label}
        </button>
        <button
          className="secondary-button"
          type="button"
          disabled={creating}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function NewKeySecret({
  created,
  onDone,
}: {
  created: CreatedAPIKey;
  onDone: () => void;
}) {
  const [copyLabel, setCopyLabel] = useState("Copy");
  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(created.key);
      setCopyLabel("Copied");
    } catch {
      setCopyLabel("Select and copy");
    }
  }
  return (
    <div className="message key-secret" role="status">
      <p>
        <strong>{created.name}</strong> is ready. Copy the key now and store it
        in your backend's secret store. The Console does not show it again.
      </p>
      <code>{created.key}</code>
      <div className="actions">
        <button className="secondary-button" onClick={() => void copy()}>
          {copyLabel}
        </button>
        <button className="quiet" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
