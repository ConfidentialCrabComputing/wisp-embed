import { useEffect, useRef, useState } from "react";
import { AssistantEditor, NoAssistantSelected } from "./assistantEditor.js";
import { emptyDraft, issueErrors, toDocument, toDraft } from "./assistantForm.js";
import type { Assistant, Draft, Model } from "./assistantForm.js";
import { AssistantList } from "./assistantList.js";
import { routePath } from "./consoleRoutes.js";
import type { Route } from "./consoleRoutes.js";
import { KnowledgeBaseScreen } from "./knowledgeBaseScreen.js";
import {
  refusalMessage,
  uncertainCreate,
  uncertainSave,
  unlistedAfterUncertainCreate,
  unreadableAfterUncertainSave,
} from "./workspaceMessages.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { isUnchanged, mayReplace, withDraft } from "./workspaceSelection.js";
import type { Selection } from "./workspaceSelection.js";

export function OrganizationWorkspace({
  api,
  route,
  navigate,
}: {
  api: ManagementAPI;
  route: Route;
  navigate: (route: Route) => void;
}) {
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
  const latest = useRef({ route, selection });
  latest.current = { route, selection };

  useEffect(() => {
    current.current = api;
    void reload(api);
    void loadModels(api);
    return () => {
      if (current.current === api) {
        current.current = undefined;
      }
    };
  }, [api]);

  const shownID = (route.view === "knowledgeBase" && route.assistantID) || "";
  useEffect(() => {
    const shown = assistants.find(
      (assistant) => assistant.assistantID === shownID,
    );
    const other = selection?.assistant?.assistantID !== shownID;
    if (shown && other && isUnchanged(selection) && !saving) {
      select(shown, toDraft(shown.document));
    }
  }, [shownID, assistants, saving]);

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
    setSelection({ assistant, draft, pristine: draft, errors: {} });
    setSaveBlocked(false);
  }

  function open(assistant: Assistant): void {
    const keep = selection?.assistant?.assistantID === assistant.assistantID && !isUnchanged(selection);
    if (!keep && !mayReplace(selection)) {
      return;
    }
    if (!keep) {
      select(assistant, toDraft(assistant.document));
    }
    if (route.view === "knowledgeBase") {
      navigate({ view: "knowledgeBase", assistantID: assistant.assistantID });
    }
  }

  async function editShown(assistantID: string): Promise<void> {
    if (saving || selection?.assistant?.assistantID === assistantID) {
      navigate({ view: "assistants" });
      return;
    }
    const started = selection;
    let shown = assistants.find((assistant) => assistant.assistantID === assistantID);
    if (!shown) {
      const read = await api.readAssistant(assistantID);
      const now = latest.current.route;
      const stillShown = now.view === "knowledgeBase" && now.assistantID === assistantID;
      if (current.current !== api || !stillShown || latest.current.selection !== started) {
        return;
      }
      if (read.kind !== "ok") {
        report(read);
        return;
      }
      shown = read.value;
    }
    if (!mayReplace(latest.current.selection)) {
      return;
    }
    select(shown, toDraft(shown.document));
    navigate({ view: "assistants" });
  }

  async function newAssistant(): Promise<void> {
    const started = selection;
    const startedPath = routePath(route);
    let catalogue = models;
    if (catalogue.length === 0) {
      catalogue = await loadModels(api);
    }
    const model = catalogue.find((entry) => entry.default) ?? catalogue[0];
    const moved = routePath(latest.current.route) !== startedPath;
    if (!model || moved || latest.current.selection !== started || !mayReplace(started)) {
      return;
    }
    select(undefined, emptyDraft(model.modelID));
    setNotice(undefined);
    navigate({ view: "assistants" });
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
    if (!selection) {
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

  let editor = <NoAssistantSelected />;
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
        onOpenKnowledgeBase={(assistantID) => {
          setNotice(undefined);
          navigate({ view: "knowledgeBase", assistantID });
        }}
      />
    );
  }
  let panel = editor;
  let selectedID = selection?.assistant?.assistantID;
  if (route.view === "knowledgeBase") {
    const { assistantID } = route;
    selectedID = assistantID;
    const name = assistants.find((entry) => entry.assistantID === assistantID)?.document.name;
    panel = <KnowledgeBaseScreen key={assistantID} api={api} assistantID={assistantID} assistantName={name} onEdit={() => void editShown(assistantID)} />;
  }
  return (
    <section className="workspace">
      <AssistantList
        assistants={assistants}
        models={models}
        selectedID={selectedID}
        loading={loading}
        loadFailed={loadFailed}
        saving={saving}
        onOpen={open}
        onNew={() => void newAssistant()}
        onRetry={() => void retryList()}
      />
      <section className="editor">
        {notice && (
          <p className="message" role="status">
            {notice}
          </p>
        )}
        {panel}
      </section>
    </section>
  );
}
