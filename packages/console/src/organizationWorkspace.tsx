import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AssistantEditor, NoAssistantSelected } from "./assistantEditor.js";
import { creation, emptyDraft, toDocument, toDraft } from "./assistantForm.js";
import { issueErrors } from "./assistantIssues.js";
import type { Assistant, Draft, Model } from "./assistantForm.js";
import { AssistantList } from "./assistantList.js";
import { IntegrationSettings } from "./integrationSettings.js";
import { PublicAccessControl } from "./publicAccessControl.js";
import { routePath } from "./consoleRoutes.js";
import type { Route } from "./consoleRoutes.js";
import { KnowledgeBaseScreen } from "./knowledgeBaseScreen.js";
import { useOnRefresh } from "./refresh.js";
import { useReportUnsavedEdits } from "./unsavedEdits.js";
import {
  refusalMessage,
  uncertainCreate,
  uncertainSave,
  unlistedAfterUncertainCreate,
  unreadableAfterUncertainSave,
} from "./workspaceMessages.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import {
  freshAssistant,
  isUnchanged,
  mayReplace,
  withDraft,
  withPublicAccessOf,
} from "./workspaceSelection.js";
import type { Selection } from "./workspaceSelection.js";

export function OrganizationWorkspace({
  api,
  serviceURL,
  route,
  navigate,
  listSlot,
  onReady,
}: {
  api: ManagementAPI;
  serviceURL: string;
  route: Route;
  navigate: (route: Route) => void;
  /** The sidebar element the list goes into; without one the list stands beside the editor. */
  listSlot?: HTMLElement | null;
  onReady?: () => void;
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
  const modelLoads = useRef(0);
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

  useOnRefresh(() => {
    void reload(api, false);
    void loadModels(api, false);
  });

  useReportUnsavedEdits(!isUnchanged(selection));

  useEffect(() => {
    const fresh = freshAssistant(selection, assistants);
    if (fresh && !saving) {
      select(fresh, toDraft(fresh.document));
    }
  }, [assistants]);

  const first = assistants[0];
  useEffect(() => {
    if (route.view === "assistants" && !selection && first) {
      select(first, toDraft(first.document));
    }
  }, [route.view, first, selection]);

  function report(outcome: Exclude<Outcome<unknown>, { kind: "ok" }>): void {
    if (outcome.kind === "refused") {
      setNotice(refusalMessage(outcome));
      return;
    }
    setNotice("The service did not confirm the result. Try again.");
  }

  async function loadModels(
    target: ManagementAPI,
    reportFailure = true,
  ): Promise<Model[]> {
    modelLoads.current += 1;
    const request = modelLoads.current;
    const catalogue = await target.listModels();
    if (current.current !== target) {
      return [];
    }
    if (catalogue.kind === "ok") {
      if (modelLoads.current === request) {
        setModels(catalogue.value);
      }
      return catalogue.value;
    }
    if (reportFailure) {
      report(catalogue);
    }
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
    onReady?.();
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
    const keep =
      selection?.assistant?.assistantID === assistant.assistantID &&
      !isUnchanged(selection);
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

  async function newAssistant(): Promise<void> {
    const started = selection;
    const startedPath = routePath(route);
    let catalogue = models;
    if (catalogue.length === 0) {
      catalogue = await loadModels(api);
    }
    const model = catalogue.find((entry) => entry.default) ?? catalogue[0];
    const moved = routePath(latest.current.route) !== startedPath;
    if (
      !model ||
      moved ||
      latest.current.selection !== started ||
      !mayReplace(started)
    ) {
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

  async function keepDraftOverNewerVersion(
    target: ManagementAPI,
    existing: Assistant,
  ): Promise<void> {
    const reread = await target.readAssistant(existing.assistantID);
    if (current.current !== target) {
      return;
    }
    const conflict = `Not saved: ${existing.document.name} changed after you opened it.`;
    if (reread.kind !== "ok") {
      setNotice(
        `${conflict} The Console could not read the newer version. Your changes are still in the editor; select Refresh, then save again.`,
      );
      return;
    }
    const newer = reread.value;
    setSelection(
      (latest) =>
        latest && {
          ...latest,
          assistant: newer,
          pristine: toDraft(newer.document),
        },
    );
    setNotice(
      `${conflict} Your changes are still in the editor. Save again to replace the newer version, or open another Assistant to discard them.`,
    );
    await reload(target, false);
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
    if (
      outcome.kind === "refused" &&
      outcome.error === "assistantChanged" &&
      existing
    ) {
      await keepDraftOverNewerVersion(target, existing);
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

  async function changePublicAccess(
    target: ManagementAPI,
    opened: Assistant,
    on: boolean,
  ): Promise<void> {
    const { assistantID } = opened;
    let reviewed: string | undefined;
    if (on) {
      reviewed = opened.updatedAt;
    }
    const outcome = await target.setPublicAccess(assistantID, on, reviewed);
    if (current.current !== target) {
      throw new Error("The Organization changed");
    }
    if (outcome.kind === "invalid") {
      setNotice(`The service refused the change: ${outcome.issues.map((issue) => issue.message).join(" ")}`);
      throw new Error("Public access did not change");
    }
    const adopt = (newer: Assistant) => {
      setSelection((latest) => latest && withPublicAccessOf(latest, newer));
    };
    let shown: Assistant | undefined;
    if (outcome.kind === "ok") {
      shown = outcome.value;
    } else {
      const conflict = outcome.kind === "refused" && outcome.error === "assistantChanged";
      if (outcome.kind === "unknown" || conflict) {
        const reread = await target.readAssistant(assistantID);
        if (reread.kind === "ok" && current.current === target) {
          shown = reread.value;
        }
      }
      if (shown?.document.publicAccess !== on) {
        if (shown) {
          adopt(shown);
        }
        if (conflict) {
          let notice = `Public access did not change: other changes to ${opened.document.name} were saved at the same time. Try again.`;
          if (on) {
            let next = "Check this version, then try again.";
            if (!shown) {
              next = "The Console could not read the newer version: select Refresh, then try again.";
            }
            notice = `Public access did not change: ${opened.document.name} changed after you opened it. ${next}`;
          }
          setNotice(notice);
          await reload(target, false);
          return;
        }
        if (shown) {
          setNotice(`Public access of ${shown.document.name} did not change. Try again.`);
        } else {
          report(outcome);
        }
        throw new Error("Public access did not change");
      }
    }
    adopt(shown);
    let state = "suspended";
    if (on) {
      state = "on";
    }
    setNotice(`Public access of ${shown.document.name} is ${state}.`);
    await reload(target, false);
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
      outcome = await api.replaceAssistant(
        existing.assistantID,
        document,
        existing.updatedAt,
      );
    } else {
      outcome = await api.createAssistant(creation(document));
    }
    if (current.current !== api) {
      return;
    }
    await reconcile(api, existing, outcome);
    if (current.current === api) {
      setSaving(false);
    }
  }

  async function deleteSelected(): Promise<void> {
    const existing = selection?.assistant;
    if (!existing) {
      return;
    }
    const outcome = await api.deleteAssistant(existing.assistantID);
    if (current.current !== api) {
      return;
    }
    const gone =
      outcome.kind === "ok" ||
      (outcome.kind === "refused" && outcome.error === "assistantNotFound");
    if (!gone) {
      await reload(api, false);
      throw new Error("The Assistant was not deleted");
    }
    setAssistants((listed) =>
      listed.filter((entry) => entry.assistantID !== existing.assistantID),
    );
    setSelection(undefined);
    setNotice(`Deleted ${existing.document.name}.`);
    navigate({ view: "assistants" });
    await reload(api, false);
  }

  const assistantsVisible =
    route.view === "assistants" || route.view === "knowledgeBase";
  let editor = <NoAssistantSelected />;
  if (selection) {
    const opened = selection.assistant;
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
        onDelete={deleteSelected}
        publicAccess={
          opened?.document.access === "noBackend" && (
            <>
              <PublicAccessControl
                assistant={opened}
                saving={saving}
                edited={!isUnchanged(selection)}
                onChange={(reviewed, on) => changePublicAccess(api, reviewed, on)}
              />
              <IntegrationSettings serviceURL={serviceURL} assistant={opened} />
            </>
          )
        }
        knowledgeBase={
          assistantsVisible &&
          selection.assistant && (
            <KnowledgeBaseScreen
              key={selection.assistant.assistantID}
              api={api}
              assistantID={selection.assistant.assistantID}
            />
          )
        }
      />
    );
  }
  const selectedID = selection?.assistant?.assistantID;
  const list = (
    <AssistantList
      assistants={assistants}
      selectedID={selectedID}
      loading={loading}
      loadFailed={loadFailed}
      saving={saving}
      onOpen={open}
      onNew={() => void newAssistant()}
      onRetry={() => void retryList()}
    />
  );
  return (
    <section className="workspace">
      {(listSlot && createPortal(list, listSlot)) || <aside>{list}</aside>}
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
