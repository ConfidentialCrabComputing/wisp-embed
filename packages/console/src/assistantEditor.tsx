import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { AccessField } from "./assistantAccess.js";
import { withAccess } from "./assistantForm.js";
import type { Assistant, Draft, FieldErrors, Model } from "./assistantForm.js";
import type { DraftView } from "./draftChanges.js";
import { InstructionsFields } from "./instructionsFields.js";
import { SettingsFields } from "./settingsFields.js";

export interface AssistantEditorProps {
  view: DraftView;
  assistant: Assistant | undefined;
  draft: Draft;
  saved: Draft;
  models: Model[];
  errors: FieldErrors;
  saving: boolean;
  onChange: (draft: Draft) => void;
  onSave: () => void;
  dock: ReactNode;
}

export const assistantFormID = "assistant-form";

export function NoAssistantSelected({ isFirst, onCreate, onSites }: { isFirst: boolean; onCreate: () => void; onSites: () => void }) {
  if (isFirst) {
    return (
      <div className="empty">
        <h2>Create your first Assistant</h2>
        <p>Write how it answers, give it files, then put it on your site.</p>
        <button type="button" className="cta-button" onClick={onCreate}>
          Create an Assistant
        </button>
        <button type="button" className="text-button" onClick={onSites}>
          I look after several sites
        </button>
      </div>
    );
  }
  return (
    <div className="empty">
      <h2>No Assistant is open</h2>
      <p>Choose one in the list, or create one with the plus button.</p>
    </div>
  );
}

/**
 * The part of the Assistant's document that one tab shows, or all of it for
 * an Assistant that does not exist yet. The draft lives above the tabs, so
 * what is typed here stays when the person changes tab.
 */
export function AssistantEditor({ view, assistant, draft, saved, models, errors, saving, onChange, onSave, dock }: AssistantEditorProps) {
  const form = useRef<HTMLFormElement>(null);
  const isNew = assistant === undefined;
  useEffect(() => {
    if (Object.keys(errors).length > 0) {
      form.current?.querySelector(".field-error")?.closest(".field")?.querySelector<HTMLElement>("input, textarea, button")?.focus();
    }
  }, [errors]);
  return (
    <form
      ref={form}
      id={assistantFormID}
      noValidate
      className="assistant-tab"
      aria-label="Assistant"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <fieldset className="form-body" disabled={saving}>
        {isNew && <AccessField access={draft.access} error={errors.access} onChange={(access) => onChange(withAccess(draft, access))} />}
        {(isNew || view === "instructions") && <InstructionsFields assistant={assistant} draft={draft} models={models} errors={errors} isBusy={saving} onChange={onChange} onKeepModel={onSave} />}
        {(isNew || view === "settings") && <SettingsFields assistant={assistant} draft={draft} saved={saved} models={models} errors={errors} isBusy={saving} onChange={onChange} />}
      </fieldset>
      {dock}
    </form>
  );
}
