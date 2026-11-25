import type { ManagementClient } from "@wisp-embed/sdk/managementClient";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AssistantEditor } from "./assistantEditor.js";
import {
  emptyDraft,
  issueErrors,
  toDocument,
  toDraft,
} from "./assistantForm.js";
import type { Assistant, Draft, FieldErrors, Model } from "./assistantForm.js";
import { modelLabel } from "./modelLabels.js";
import { createManagementAPI } from "./managementAPI.js";
import {
  refusalMessage,
  uncertainCreate,
  uncertainSave,
  unlistedAfterUncertainCreate,
  unreadableAfterUncertainSave,
} from "./workspaceMessages.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";

interface Selection {
  assistant: Assistant | undefined;
  draft: Draft;
  errors: FieldErrors;
}

function withDraft(selection: Selection, draft: Draft): Selection {
  if (draft.clientTools.length === selection.draft.clientTools.length) {
    return { ...selection, draft };
  }
  const errors = Object.fromEntries(
    Object.entries(selection.errors).filter(
      ([field]) => !field.startsWith("clientTools."),
    ),
  );
  return { ...selection, draft, errors };
}

export function OrganizationWorkspace({
  createClient,
}: {
  createClient: () => ManagementClient;
}) {
  const [api, setAPI] = useState<ManagementAPI>();
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [selection, setSelection] = useState<Selection>();
  const [notice, setNotice] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveBlocked, setSaveBlocked] = useState(false);
  const current = useRef<ManagementAPI>(undefined);
  const reloads = useRef(0);

  useEffect(() => {
    const client = createClient();
    const created = createManagementAPI(client);
    current.current = created;
    setAPI(created);
    void reload(created);
    void loadModels(created);
    return () => {
      if (current.current === created) {
        current.current = undefined;
      }
      client.close();
    };
  }, []);

  function report(outcome: Exclude<Outcome<unknown>, { kind: "ok" }>): void {
    if (outcome.kind === "refused") {
      setNotice(refusalMessage(outcome));
      return;
    }
    setNotice("The service did not confirm the result. Try again.");
  }

  async function loadModels(target: ManagementAPI): Promise<Model[]> {
    const catalogue = await target.listModels();
    if (current.current !== target) {
      return [];
    }
    if (catalogue.kind === "ok") {
      setModels(catalogue.value);
      return catalogue.value;
    }
    report(catalogue);
    return [];
  }

  async function reload(
    target: ManagementAPI,
    reportFailure = true,
  ): Promise<boolean> {
    reloads.current += 1;
    const request = reloads.current;
    const listed = await target.listAssistants();
    if (current.current !== target || reloads.current !== request) {
      return listed.kind === "ok";
    }
    setLoading(false);
    if (listed.kind === "ok") {
      setAssistants(listed.value);
      setLoadFailed(false);
      return true;
    }
    setLoadFailed(true);
    if (reportFailure) {
      report(listed);
    }
    return false;
  }

  async function retryList(): Promise<void> {
    if (!api) {
      return;
    }
    setLoadFailed(false);
    setLoading(true);
    await reload(api);
  }

  function select(assistant: Assistant | undefined, draft: Draft): void {
    setSelection({ assistant, draft, errors: {} });
    setSaveBlocked(false);
  }

  async function newAssistant(): Promise<void> {
    if (!api) {
      return;
    }
    let catalogue = models;
    if (catalogue.length === 0) {
      catalogue = await loadModels(api);
    }
    const model = catalogue.find((entry) => entry.default) ?? catalogue[0];
    if (!model) {
      return;
    }
    select(undefined, emptyDraft(model.modelID));
    setNotice(undefined);
  }

  async function rereadAfterUncertainSave(
    target: ManagementAPI,
    assistantID: string,
  ): Promise<void> {
    setSaveBlocked(true);
    const reread = await target.readAssistant(assistantID);
    if (current.current !== target) {
      return;
    }
    if (reread.kind === "ok") {
      select(reread.value, toDraft(reread.value.document));
      setNotice(uncertainSave);
      return;
    }
    setNotice(unreadableAfterUncertainSave);
  }

  async function reconcile(
    target: ManagementAPI,
    existing: Assistant | undefined,
    outcome: Outcome<Assistant>,
  ): Promise<void> {
    if (outcome.kind === "ok") {
      select(outcome.value, toDraft(outcome.value.document));
      setNotice(
        `Saved ${outcome.value.document.name}. The next Turn uses this configuration.`,
      );
      await reload(target, false);
      return;
    }
    if (outcome.kind === "invalid") {
      const issues = issueErrors(outcome.issues);
      setSelection((latest) => latest && { ...latest, errors: issues });
      return;
    }
    if (outcome.kind === "unknown" && existing) {
      await rereadAfterUncertainSave(target, existing.assistantID);
      await reload(target, false);
      return;
    }
    if (outcome.kind === "unknown") {
      setSaveBlocked(true);
      setNotice(uncertainCreate);
      if (!(await reload(target, false))) {
        setNotice(unlistedAfterUncertainCreate);
      }
      return;
    }
    report(outcome);
  }

  async function save(): Promise<void> {
    if (!api || !selection) {
      return;
    }
    const { document, errors } = toDocument(selection.draft);
    setSelection((latest) => latest && { ...latest, errors });
    if (Object.keys(errors).length > 0) {
      return;
    }
    setSaving(true);
    setNotice(undefined);
    const existing = selection.assistant;
    let outcome: Outcome<Assistant>;
    if (existing) {
      outcome = await api.replaceAssistant(existing.assistantID, document);
    } else {
      outcome = await api.createAssistant(document);
    }
    if (current.current !== api) {
      return;
    }
    await reconcile(api, existing, outcome);
    if (current.current === api) {
      setSaving(false);
    }
  }

  let editor = (
    <div className="empty">
      <h2>Select an Assistant</h2>
      <p>Create one to configure its model, prompt, Client Tools and limits.</p>
    </div>
  );
  if (selection) {
    editor = (
      <AssistantEditor
        assistant={selection.assistant}
        draft={selection.draft}
        models={models}
        errors={selection.errors}
        saving={saving}
        saveBlocked={saveBlocked}
        onChange={(draft) =>
          setSelection((latest) => latest && withDraft(latest, draft))
        }
        onSave={() => void save()}
      />
    );
  }
  let list = assistants.map((assistant) => (
    <li key={assistant.assistantID}>
      <button
        className="assistant-row"
        disabled={saving}
        onClick={() => select(assistant, toDraft(assistant.document))}
        aria-current={
          selection?.assistant?.assistantID === assistant.assistantID
        }
      >
        <strong>{assistant.document.name}</strong>
        <span>{modelLabel(models, assistant.document.model)}</span>
        <time dateTime={assistant.updatedAt}>
          Updated {new Date(assistant.updatedAt).toLocaleString()}
        </time>
      </button>
    </li>
  ));
  let listNote: ReactNode;
  if (loadFailed) {
    listNote = (
      <>
        The Assistants could not be loaded.{" "}
        <button onClick={() => void retryList()}>Retry</button>
      </>
    );
  } else if (loading) {
    listNote = "Loading…";
  } else if (assistants.length === 0) {
    listNote = "No Assistants yet.";
  }
  if (listNote) {
    list = [
      <li key="note" className="muted">
        {listNote}
      </li>,
    ];
  }
  return (
    <section className="workspace">
      <aside>
        <div className="aside-heading">
          <h1>Assistants</h1>
          <button onClick={() => void newAssistant()} disabled={!api || saving}>
            New Assistant
          </button>
        </div>
        <ul aria-label="Assistants">{list}</ul>
      </aside>
      <section className="editor">
        {notice && (
          <p className="message" role="status">
            {notice}
          </p>
        )}
        {editor}
      </section>
    </section>
  );
}
