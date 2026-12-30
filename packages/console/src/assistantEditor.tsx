import { useState } from "react";
import type { ReactNode } from "react";
import { AccessField } from "./assistantAccess.js";
import { ConfirmModal } from "./confirmModal.js";
import { CopyID } from "./copyID.js";
import { RefreshButton } from "./refresh.js";
import {
  capWarning,
  emptyTool,
  maximumAssistantTokens,
  maximumAssistantTurns,
  maximumAttachmentBytesPerDay,
  maximumDictationSecondsPerDay,
  maximumConcurrentDocumentReads,
  promptVariables,
  withAccess,
} from "./assistantForm.js";
import type {
  Assistant,
  Draft,
  FieldErrors,
  Model,
  ToolDraft,
} from "./assistantForm.js";
import { Field } from "./formField.js";
import { formatDateTime } from "./formatting.js";
import { modelLabel, modelOptionLabel } from "./modelLabels.js";
import { CancelOnDisconnectField } from "./cancelOnDisconnectField.js";
import { RealtimeDictationField } from "./realtimeDictationField.js";
import { ToolEditor } from "./toolEditor.js";

export interface AssistantEditorProps {
  assistant: Assistant | undefined;
  draft: Draft;
  models: Model[];
  errors: FieldErrors;
  saving: boolean;
  saveBlocked: boolean;
  onChange: (draft: Draft) => void;
  onSave: () => void;
  onDelete?: () => Promise<void>;
  knowledgeBase?: ReactNode;
  publicAccess?: ReactNode;
}

function DeleteSection({
  assistant,
  disabled,
  onDelete,
}: {
  assistant: Assistant;
  disabled: boolean;
  onDelete: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const name = assistant.document.name;
  return (
    <section className="delete-assistant" aria-label="Delete Assistant">
      <h3>Delete Assistant</h3>
      <p className="helper-text">
        Its Conversations and its Knowledge Base files are deleted with it.
      </p>
      <button
        type="button"
        className="danger-button"
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        Delete Assistant
      </button>
      {confirming && (
        <ConfirmModal
          title={`Delete ${name}?`}
          text={`${name}, its Conversations and its Knowledge Base files are deleted. End Users can no longer open it. This cannot be undone.`}
          actionLabel="Delete"
          failure="The Assistant could not be deleted. Try again."
          onConfirm={onDelete}
          onClose={() => setConfirming(false)}
        />
      )}
    </section>
  );
}

function WithdrawalNotice({
  assistant,
  models,
}: {
  assistant: Assistant;
  models: Model[];
}) {
  const withdrawal = assistant.modelWithdrawal;
  if (!withdrawal) {
    return null;
  }
  return (
    <p className="notice" role="status">
      Model {withdrawal.previousModelID} was withdrawn on{" "}
      {formatDateTime(withdrawal.movedAt)}. This Assistant now uses{" "}
      {modelLabel(models, assistant.document.model)}. Saving clears this notice.
    </p>
  );
}

export function NoAssistantSelected() {
  return (
    <div className="empty">
      <h2>Select an Assistant</h2>
      <RefreshButton />
      <p>Create one to configure its model, prompt, Client Tools and limits.</p>
    </div>
  );
}

export function AssistantEditor({
  assistant,
  draft,
  models,
  errors,
  saving,
  saveBlocked,
  onChange,
  onSave,
  onDelete,
  knowledgeBase,
  publicAccess,
}: AssistantEditorProps) {
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    onChange({ ...draft, [key]: value });
  const setTool = (index: number, tool: ToolDraft) =>
    set(
      "clientTools",
      draft.clientTools.map((current, position) => {
        if (position === index) {
          return tool;
        }
        return current;
      }),
    );
  const variables = promptVariables(draft.template);
  const outputTokens = models.find(
    (model) => model.modelID === draft.model,
  )?.outputTokens;
  let heading = "New Assistant";
  if (assistant) {
    heading = `Edit ${assistant.document.name}`;
  }
  let variableText = "none";
  if (variables.length > 0) {
    variableText = variables.join(", ");
  }
  const withoutBackend = draft.access === "noBackend";
  let budgetPlaceholder = "No limit";
  let attachmentPlaceholder = "No limit";
  let readsPlaceholder = "No limit";
  let dictationPlaceholder = "No limit";
  if (withoutBackend) {
    budgetPlaceholder = "Required";
    attachmentPlaceholder = "Needed for attachments";
    readsPlaceholder = "Needed for documents";
    dictationPlaceholder = "Needed for dictation";
  }
  const attachmentsOff = withoutBackend && draft.attachmentBytesPerDay.trim() === "";
  let shownImages = draft.imagesPerMessage;
  let shownDocuments = draft.documentsPerMessage;
  const dictationOff =
    withoutBackend && draft.dictationSecondsPerDay.trim() === "";
  let shownDictation = draft.dictation;
  if (dictationOff) {
    shownDictation = false;
  }
  if (attachmentsOff) {
    shownImages = "0";
    shownDocuments = "0";
  }
  let saveLabel = "Save Assistant";
  if (saving) {
    saveLabel = "Saving…";
  }
  return (
    <form
      noValidate
      aria-label="Assistant"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="editor-heading">
        <h2>{heading}</h2>
        <div className="editor-actions">
          <RefreshButton />
          <button
            type="submit"
            className="cta-button"
            disabled={saving || saveBlocked}
          >
            {saveLabel}
          </button>
        </div>
      </div>
      {assistant && (
        <p className="id-line assistant-id">
          <span>Assistant ID</span>
          <CopyID key={assistant.assistantID} value={assistant.assistantID} />
        </p>
      )}
      <fieldset className="form-body" disabled={saving}>
        {assistant && (
          <WithdrawalNotice assistant={assistant} models={models} />
        )}
        {errors.form && (
          <p className="error" role="alert">
            {errors.form}
          </p>
        )}
        <AccessField
          saved={assistant !== undefined}
          access={draft.access}
          error={errors.access}
          onChange={(access) => onChange(withAccess(draft, access))}
        >
          {publicAccess}
        </AccessField>
        <Field label="Name" error={errors.name}>
          <input
            value={draft.name}
            onChange={(event) => set("name", event.target.value)}
          />
        </Field>
        <Field label="Model" error={errors.model}>
          <select
            value={draft.model}
            onChange={(event) => set("model", event.target.value)}
          >
            {models.map((model) => (
              <option key={model.modelID} value={model.modelID}>
                {modelOptionLabel(model)}
              </option>
            ))}
            {draft.model !== "" && models.length === 0 && (
              <option value={draft.model}>{draft.model}</option>
            )}
            {draft.model !== "" && models.length > 0 && !models.some((model) => model.modelID === draft.model) && (
              <option value={draft.model}>
                {draft.model} (not in the catalogue)
              </option>
            )}
          </select>
        </Field>
        <Field label="Prompt template" error={errors.template}>
          <textarea
            value={draft.template}
            onChange={(event) => set("template", event.target.value)}
          />
        </Field>
        <p className="variables" aria-label="Prompt Variables">
          Prompt Variables: {variableText}
        </p>
        {knowledgeBase}
        <section className="tools" aria-label="Client Tools">
          <div className="section-heading">
            <h3>Client Tools</h3>
            <button
              type="button"
              className="quiet"
              onClick={() =>
                set("clientTools", [...draft.clientTools, emptyTool()])
              }
            >
              Add Client Tool
            </button>
          </div>
          {errors.clientTools && (
            <p className="field-error" role="alert">
              {errors.clientTools}
            </p>
          )}
          {draft.clientTools.map((tool, index) => (
            <ToolEditor
              key={index}
              tool={tool}
              index={index}
              errors={errors}
              onChange={(next) => setTool(index, next)}
              onRemove={() =>
                set(
                  "clientTools",
                  draft.clientTools.filter(
                    (_tool, position) => position !== index,
                  ),
                )
              }
            />
          ))}
        </section>
        <fieldset className="limits">
          <legend>Limits</legend>
          <Field
            label="Tokens per End User per day"
            error={errors.tokensPerEndUserPerDay}
          >
            <input
              type="number"
              min="1"
              value={draft.tokensPerEndUserPerDay}
              onChange={(event) =>
                set("tokensPerEndUserPerDay", event.target.value)
              }
            />
          </Field>
          <Field
            label="Concurrent Turns per End User"
            error={errors.concurrentTurnsPerEndUser}
          >
            <input
              type="number"
              min="1"
              max="100"
              value={draft.concurrentTurnsPerEndUser}
              onChange={(event) =>
                set("concurrentTurnsPerEndUser", event.target.value)
              }
            />
          </Field>
          <Field
            label="Assistant tokens per day"
            error={errors.tokensPerDay}
            warning={capWarning(draft.tokensPerDay, outputTokens)}
          >
            <input
              type="number"
              min="1"
              max={maximumAssistantTokens}
              placeholder={budgetPlaceholder}
              value={draft.tokensPerDay}
              onChange={(event) => set("tokensPerDay", event.target.value)}
            />
          </Field>
          <Field
            label="Assistant tokens per month"
            error={errors.tokensPerMonth}
            warning={capWarning(draft.tokensPerMonth, outputTokens)}
          >
            <input
              type="number"
              min="1"
              max={maximumAssistantTokens}
              placeholder={budgetPlaceholder}
              value={draft.tokensPerMonth}
              onChange={(event) => set("tokensPerMonth", event.target.value)}
            />
          </Field>
          <Field label="Concurrent Turns on the Assistant" error={errors.concurrentTurns}>
            <input
              type="number"
              min="1"
              max={maximumAssistantTurns}
              placeholder={budgetPlaceholder}
              value={draft.concurrentTurns}
              onChange={(event) => set("concurrentTurns", event.target.value)}
            />
          </Field>
          <Field label="Image bytes" error={errors.imageBytes}>
            <input
              type="number"
              min="1"
              value={draft.imageBytes}
              onChange={(event) => set("imageBytes", event.target.value)}
            />
          </Field>
          <Field label="Images per message" error={errors.imagesPerMessage}>
            <input
              type="number"
              min="0"
              disabled={attachmentsOff}
              value={shownImages}
              onChange={(event) => set("imagesPerMessage", event.target.value)}
            />
          </Field>
          <Field label="Document bytes" error={errors.documentBytes}>
            <input
              type="number"
              min="1"
              value={draft.documentBytes}
              onChange={(event) => set("documentBytes", event.target.value)}
            />
          </Field>
          <Field
            label="Documents per message"
            error={errors.documentsPerMessage}
          >
            <input
              type="number"
              min="0"
              disabled={attachmentsOff}
              value={shownDocuments}
              onChange={(event) =>
                set("documentsPerMessage", event.target.value)
              }
            />
          </Field>
          <Field
            label="Attachment bytes per day"
            error={errors.attachmentBytesPerDay}
          >
            <input
              type="number"
              min="1"
              max={maximumAttachmentBytesPerDay}
              placeholder={attachmentPlaceholder}
              value={draft.attachmentBytesPerDay}
              onChange={(event) =>
                set("attachmentBytesPerDay", event.target.value)
              }
            />
          </Field>
          <Field
            label="Concurrent document reads"
            error={errors.concurrentDocumentReads}
          >
            <input
              type="number"
              min="1"
              max={maximumConcurrentDocumentReads}
              placeholder={readsPlaceholder}
              value={draft.concurrentDocumentReads}
              onChange={(event) =>
                set("concurrentDocumentReads", event.target.value)
              }
            />
          </Field>
          <Field
            label="Dictation seconds per day"
            error={errors.dictationSecondsPerDay}
          >
            <input
              type="number"
              min="1"
              max={maximumDictationSecondsPerDay}
              placeholder={dictationPlaceholder}
              value={draft.dictationSecondsPerDay}
              onChange={(event) =>
                set("dictationSecondsPerDay", event.target.value)
              }
            />
          </Field>
        </fieldset>
        <Field label="Retention (minutes)" error={errors.retentionMinutes}>
          <input
            type="number"
            min="15"
            value={draft.retentionMinutes}
            onChange={(event) => set("retentionMinutes", event.target.value)}
          />
        </Field>
        <Field
          label="Allowed origins (one per line)"
          error={errors.allowedOrigins}
        >
          <textarea
            value={draft.allowedOrigins}
            onChange={(event) => set("allowedOrigins", event.target.value)}
          />
        </Field>
        <Field label="Enable dictation" error={errors.dictation}>
          <input
            type="checkbox"
            disabled={dictationOff}
            checked={shownDictation}
            onChange={(event) =>
              onChange({
                ...draft,
                dictation: event.target.checked,
                realtimeDictation:
                  event.target.checked &&
                  assistant?.document.realtimeDictation === true,
              })
            }
          />
        </Field>
        {shownDictation && (
          <RealtimeDictationField
            checked={draft.realtimeDictation}
            error={errors.realtimeDictation}
            onChange={(checked) => set("realtimeDictation", checked)}
          />
        )}
        <CancelOnDisconnectField
          checked={draft.cancelOnDisconnect}
          error={errors.cancelOnDisconnect}
          onChange={(checked) => set("cancelOnDisconnect", checked)}
        />
      </fieldset>
      {assistant && onDelete && (
        <DeleteSection
          key={assistant.assistantID}
          assistant={assistant}
          disabled={saving}
          onDelete={onDelete}
        />
      )}
    </form>
  );
}
