import { useState } from "react";
import type { FormEvent } from "react";
import type { AssistantLookup } from "./assistantLookup.js";
import { Field } from "./formField.js";
import { CopyID } from "./copyID.js";
import { formatDateTime } from "./formatting.js";
import type { ManagementAPI, RequestedAPIKey } from "./managementAPI.js";
import { Modal } from "./modal.js";
import { refusalMessage } from "./workspaceMessages.js";

export const tooManyPendingKeys =
  "This Organization already has 20 keys that wait for approval. Cancel a request, or ask the holder of the enrollment key to approve some, then try again.";
export const uncertainKeyRequest =
  "We could not confirm whether the request was sent. The list was reloaded: check it, and cancel a request you do not recognize.";

export interface APIKeyCreateFormProps {
  api: ManagementAPI;
  lookup: AssistantLookup;
  onRequested: (requested: RequestedAPIKey) => void;
  onUncertain: () => void;
  onCancel: () => void;
  onBusyChange: (busy: boolean) => void;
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
  onRequested,
  onUncertain,
  onCancel,
  onBusyChange,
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
    onBusyChange(true);
    const outcome = await api.requestAPIKey({
      name: name.trim(),
      assistantIDs,
    });
    setCreating(false);
    onBusyChange(false);
    if (outcome.kind === "ok") {
      onRequested(outcome.value);
      return;
    }
    if (outcome.kind === "invalid") {
      setFailure(outcome.issues.map((issue) => issue.message).join(" "));
      return;
    }
    if (outcome.kind === "refused" && outcome.error === "tooManyPendingKeys") {
      setFailure(tooManyPendingKeys);
      return;
    }
    if (outcome.kind === "refused") {
      setFailure(refusalMessage(outcome));
      return;
    }
    setFailure(uncertainKeyRequest);
    onUncertain();
  }

  const note = reachNote(lookup);
  let label = "Request key";
  if (creating) {
    label = "Requesting…";
  }
  return (
    <form
      className="modal-section"
      aria-label="Request an API key"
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
        <button
          className="secondary-button"
          type="button"
          disabled={creating}
          onClick={onCancel}
        >
          Cancel
        </button>
        <button className="cta-button" type="submit" disabled={creating}>
          {label}
        </button>
      </div>
    </form>
  );
}

function KeyRequestSent({
  requested,
  onDone,
}: {
  requested: RequestedAPIKey;
  onDone: () => void;
}) {
  return (
    <section className="modal-section" role="status" aria-label="Key requested">
      <h3>Key requested</h3>
      <p>
        <strong>{requested.name}</strong> waits for approval by the person who
        holds the Organization's enrollment key. The request expires on{" "}
        {formatDateTime(requested.pendingUntil)}, 24 hours after you sent it.
      </p>
      <p className="id-line">
        Key ID <CopyID value={requested.keyID} />
      </p>
      <p>
        If you hold the enrollment key or a passkey, approve it from its row
        below. The secret shows once, after the approval.
      </p>
      <div className="actions">
        <button className="cta-button" onClick={onDone}>
          Done
        </button>
      </div>
    </section>
  );
}

/*
 * Requests a key in a modal: the form first, then what the request became.
 * The list reloads once the request is sent; the modal stays open until Done.
 */
export function RequestKeyModal({
  api,
  lookup,
  onRequested,
  onUncertain,
  onClose,
}: {
  api: ManagementAPI;
  lookup: AssistantLookup;
  onRequested: () => void;
  onUncertain: () => void;
  onClose: () => void;
}) {
  const [requested, setRequested] = useState<RequestedAPIKey>();
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Request an API key" busy={busy} onClose={onClose}>
      {requested && <KeyRequestSent requested={requested} onDone={onClose} />}
      {!requested && (
        <APIKeyCreateForm
          api={api}
          lookup={lookup}
          onRequested={(key) => {
            setRequested(key);
            onRequested();
          }}
          onUncertain={onUncertain}
          onCancel={onClose}
          onBusyChange={setBusy}
        />
      )}
    </Modal>
  );
}
