import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Installation } from "@usewisp/embed-protocol/installation";
import { AssistantEditor, assistantFormID, NoAssistantSelected } from "./assistantEditor.js";
import { creation, emptyDraft, toDocument, toDraft } from "./assistantForm.js";
import { issueErrors } from "./assistantIssues.js";
import type { Assistant, Draft, FieldErrors, Model } from "./assistantForm.js";
import { AssistantHeading } from "./assistantHeading.js";
import type { TabMark } from "./assistantHeading.js";
import { AssistantList } from "./assistantList.js";
import { AppearanceTab } from "./appearanceTab.js";
import { routeAssistantID, routePath } from "./consoleRoutes.js";
import type { AssistantView, Route } from "./consoleRoutes.js";
import { draftChanges, viewsWithErrors } from "./draftChanges.js";
import type { DraftView } from "./draftChanges.js";
import { DockBar, EditorDock } from "./editorDock.js";
import type { Notice } from "./editorDock.js";
import { KnowledgeBaseScreen } from "./knowledgeBaseScreen.js";
import { useOnRefresh } from "./refresh.js";
import { SitesTab } from "./sitesTab.js";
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
  withAddedOrigin,
  withDraft,
  withPublicAccessOf,
} from "./workspaceSelection.js";
import type { Selection } from "./workspaceSelection.js";

const viewNames: Record<DraftView, string> = { instructions: "Instructions", settings: "Settings" };

const bad = (text: string): Notice => ({ tone: "bad", text });
const good = (text: string): Notice => ({ tone: "good", text });

function viewOf(route: Route): AssistantView {
  if ("assistantID" in route) {
    return route.view;
  }
  return "instructions";
}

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
  const [installations, setInstallations] = useState<Installation[]>([]);
  const [notice, setNotice] = useState<Notice>();
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveBlocked, setSaveBlocked] = useState(false);
  const [lookEdited, setLookEdited] = useState(false);
  const current = useRef<ManagementAPI>(undefined);
  const reloads = useRef(0);
  const knowledgeID = useRef<string>(undefined);
  const page = useRef<HTMLDivElement>(null);
  const latest = useRef({ route, selection });
  latest.current = { route, selection };

  useEffect(() => {
    current.current = api;
    void reload(api);
    void loadModels(api);
    void loadInstallations(api);
    return () => {
      if (current.current === api) {
        current.current = undefined;
      }
    };
  }, [api]);

  const shownID = routeAssistantID(route) ?? "";
  useEffect(() => {
    const shown = assistants.find(
      (assistant) => assistant.assistantID === shownID,
    );
    const other = selection?.assistant?.assistantID !== shownID;
    if (shown && other && isUnchanged(selection) && !lookEdited && !saving) {
      select(shown, toDraft(shown.document));
    }
  }, [shownID, assistants, saving]);

  useOnRefresh(() => {
    void reload(api, false);
    void loadInstallations(api);
  });

  useReportUnsavedEdits(!isUnchanged(selection) || lookEdited);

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
      setNotice(bad(refusalMessage(outcome)));
      return;
    }
    setNotice(bad("The service did not confirm the result. Try again."));
  }

  async function loadInstallations(target: ManagementAPI): Promise<void> {
    const listed = await target.listInstallations().catch(() => undefined);
    if (current.current === target && listed?.kind === "ok") {
      setInstallations(listed.value.installations);
    }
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

  function mayLeaveLook(): boolean {
    return !lookEdited || window.confirm("Discard the changes to the appearance that you did not save?");
  }

  function open(assistant: Assistant): void {
    const keep =
      selection?.assistant?.assistantID === assistant.assistantID &&
      !isUnchanged(selection);
    if (!keep && !(mayReplace(selection) && mayLeaveLook())) {
      return;
    }
    if (!keep) {
      select(assistant, toDraft(assistant.document));
    }
    if ("assistantID" in route) {
      navigate({ view: route.view, assistantID: assistant.assistantID });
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
      !mayReplace(started) ||
      !mayLeaveLook()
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
      setNotice(bad(uncertainSave));
      return;
    }
    setNotice(bad(unreadableAfterUncertainSave));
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
        bad(
          `${conflict} The Console could not read the newer version. Your changes are still here: select Refresh, then save again.`,
        ),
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
      bad(
        `${conflict} Your changes are still here. Save again to replace the newer version, or discard them to see it.`,
      ),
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
      let done = `Saved ${outcome.value.document.name}. It applies from the next message.`;
      if (!existing) {
        done = `Created ${outcome.value.document.name}. Next, give it files in Knowledge.`;
      }
      setNotice(good(done));
      await reload(target, false);
      return;
    }
    if (outcome.kind === "invalid") {
      showErrors(issueErrors(outcome.issues));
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
      setNotice(bad(uncertainCreate));
      if (!(await reload(target, false))) {
        setNotice(bad(unlistedAfterUncertainCreate));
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
      setNotice(bad(`The service refused the change: ${outcome.issues.map((issue) => issue.message).join(" ")}`));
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
          let notice = `Nothing changed: other changes to ${opened.document.name} were saved at the same time. Try again.`;
          if (on) {
            let next = "Check this version, then try again.";
            if (!shown) {
              next = "The Console could not read the newer version: select Refresh, then try again.";
            }
            notice = `Nothing changed: ${opened.document.name} was saved by someone else after you opened it. ${next}`;
          }
          setNotice(bad(notice));
          await reload(target, false);
          return;
        }
        if (shown) {
          setNotice(bad(`${shown.document.name} did not change. Try again.`));
        } else {
          report(outcome);
        }
        throw new Error("Public access did not change");
      }
    }
    adopt(shown);
    let state = "is paused.";
    if (on) {
      state = "answers visitors now.";
    }
    setNotice(good(`${shown.document.name} ${state}`));
    await reload(target, false);
  }

  function showErrors(errors: FieldErrors): void {
    setSelection((latest) => latest && { ...latest, errors });
    const views = viewsWithErrors(errors);
    const [first] = views;
    const { route: shownRoute, selection: shownSelection } = latest.current;
    if (!first || !shownSelection) {
      return;
    }
    if (!shownSelection.assistant) {
      setNotice(bad("Correct what is marked in red, then create it again."));
      return;
    }
    setNotice(bad(`Correct what is marked in red in ${views.map((entry) => viewNames[entry]).join(" and ")}, then save again.`));
    if (!views.some((entry) => entry === viewOf(shownRoute))) {
      navigate({ view: first, assistantID: shownSelection.assistant.assistantID });
    }
  }

  async function save(): Promise<void> {
    if (!selection) {
      return;
    }
    const { document, errors } = toDocument(selection.draft);
    if (Object.keys(errors).length > 0) {
      showErrors(errors);
      return;
    }
    setSelection((latest) => latest && { ...latest, errors });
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

  const assistantsVisible = route.view === "assistants" || routeAssistantID(route) !== undefined;
  const view = viewOf(route);
  const opened = selection?.assistant;
  const isPublic = opened?.document.access === "noBackend";
  useLayoutEffect(() => {
    if (page.current && page.current.getBoundingClientRect().top < 0) {
      page.current.scrollIntoView();
    }
  }, [view, opened?.assistantID]);
  if (view === "knowledgeBase") {
    knowledgeID.current = opened?.assistantID;
  }
  const changes = (selection && draftChanges(selection.draft, selection.pristine)) ?? [];
  const marks: Partial<Record<AssistantView, TabMark>> = {};
  for (const change of changes) {
    marks[change.view] = "unsaved";
  }
  if (lookEdited) {
    marks.appearance = "unsaved";
  }
  for (const wrong of viewsWithErrors(selection?.errors ?? {})) {
    marks[wrong] = "wrong";
  }
  function openView(next: AssistantView): void {
    if (!opened) {
      return;
    }
    setNotice((shown) => {
      if (shown?.tone === "good") {
        return undefined;
      }
      return shown;
    });
    navigate({ view: next, assistantID: opened.assistantID });
  }
  function discard(): void {
    if (!mayReplace(selection)) {
      return;
    }
    setNotice(undefined);
    if (opened) {
      select(opened, toDraft(opened.document));
      return;
    }
    setSelection(undefined);
  }
  const dock = (bar?: ReactNode) => (
    <EditorDock notice={notice} onDismiss={() => setNotice(undefined)}>
      {bar}
    </EditorDock>
  );
  let [barTitle, saveLabel] = ["Not saved yet", "Save changes"];
  let barDetail = [...new Set(changes.map((change) => change.label))].join(", ");
  if (!opened) {
    [barTitle, saveLabel, barDetail] = ["New Assistant", "Create Assistant", "It does not answer anyone until you connect it."];
  }
  if (saving) {
    saveLabel = "Saving…";
  }
  const saveBar = (changes.length > 0 || !opened) && (
    <DockBar title={barTitle} detail={barDetail}>
      <button type="button" className="plain-button" disabled={saving} onClick={discard}>
        Discard
      </button>
      <button type="submit" form={assistantFormID} className="cta-button" disabled={saving || saveBlocked}>
        {saveLabel}
      </button>
    </DockBar>
  );
  const createPublic = () => navigate({ view: "install" });
  const selectedID = selection?.assistant?.assistantID;
  const list = (
    <AssistantList
      assistants={assistants}
      installations={installations}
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
        {!selection && (
          <div className="assistant-page">
            {(loading && <div className="placeholder" data-size="page" />) || <NoAssistantSelected isFirst={!loadFailed && assistants.length === 0} onCreate={() => void newAssistant()} onSites={() => navigate({ view: "houseStyle" })} />}
            {dock()}
          </div>
        )}
        {selection && (
          <div ref={page} className="assistant-page">
            <AssistantHeading name={opened?.document.name} view={view} marks={marks} isPublic={isPublic} onSelect={openView} />
            {(!opened || view === "instructions" || view === "settings") && (
              <AssistantEditor
                key={opened?.assistantID ?? "new"}
                view={(view === "settings" && "settings") || "instructions"}
                assistant={opened}
                draft={selection.draft}
                saved={selection.pristine}
                models={models}
                errors={selection.errors}
                saving={saving}
                onChange={(draft) => setSelection((latest) => latest && withDraft(latest, draft))}
                onSave={() => void save()}
                dock={dock(saveBar)}
              />
            )}
            {opened && assistantsVisible && knowledgeID.current === opened.assistantID && (
              <div hidden={view !== "knowledgeBase"} className="kept-tab">
                <KnowledgeBaseScreen key={opened.assistantID} api={api} assistantID={opened.assistantID} onNotice={setNotice} />
                {view === "knowledgeBase" && dock()}
              </div>
            )}
            {opened && (view === "appearance" || lookEdited) && (
              <div hidden={view !== "appearance"} className="kept-tab">
                <AppearanceTab
                  key={opened.assistantID}
                  api={api}
                  assistant={opened}
                  isShown={view === "appearance"}
                  dock={(bar) => view === "appearance" && dock(bar)}
                  onNotice={setNotice}
                  onEdited={setLookEdited}
                  onCreatePublic={createPublic}
                />
              </div>
            )}
            {opened && view === "sites" && (
              <SitesTab
                key={opened.assistantID}
                api={api}
                serviceURL={serviceURL}
                assistant={opened}
                isEdited={!isUnchanged(selection)}
                dock={dock()}
                onNotice={setNotice}
                onPublicAccess={(reviewed, on) => changePublicAccess(api, reviewed, on)}
                onAllowed={(newer, origin) => setSelection((latest) => latest && withAddedOrigin(latest, newer, origin))}
                onChanged={async () => {
                  await Promise.all([reload(api, false), loadInstallations(api)]);
                }}
                onOpenAppearance={() => openView("appearance")}
                onCreatePublic={createPublic}
              />
            )}
          </div>
        )}
      </section>
    </section>
  );
}
