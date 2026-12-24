import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { presentationSchema } from "@usewisp/embed-protocol/installation";
import type { Appearance, Presentation } from "@usewisp/embed-protocol/installation";
import { AppearanceFields } from "./appearanceFields.js";
import { AppearancePreview } from "./appearancePreview.js";
import type { Assistant } from "./assistantForm.js";
import { ConfirmModal } from "./confirmModal.js";
import { conversationsIn } from "./connectSteps.js";
import { hostOf } from "./connectRequest.js";
import { DockBar } from "./editorDock.js";
import type { Notice } from "./editorDock.js";
import { formatCount, formatShortDateTime } from "./formatting.js";
import type { InstallationList } from "./installationsAPI.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { NeedsPublic } from "./needsPublic.js";
import { outcomeText } from "./outcomeText.js";

function cleaned(look: Presentation): Presentation {
  return { ...look, starterQuestions: look.starterQuestions.map((question) => question.trim()).filter(Boolean) };
}

function same(first: Presentation | undefined, second: Presentation): boolean {
  return first !== undefined && JSON.stringify(presentationSchema.parse(first)) === JSON.stringify(presentationSchema.safeParse(second).data);
}

export interface AppearanceTabProps {
  api: ManagementAPI;
  assistant: Assistant;
  isShown: boolean;
  dock: (bar?: ReactNode) => ReactNode;
  onNotice: (notice: Notice | undefined) => void;
  onEdited: (edited: boolean) => void;
  onCreatePublic: () => void;
}

export function AppearanceTab({ api, assistant, isShown, dock, onNotice, onEdited, onCreatePublic }: AppearanceTabProps) {
  const isPublic = assistant.document.access === "noBackend";
  const [stored, setStored] = useState<Appearance>();
  const [list, setList] = useState<InstallationList>();
  const [look, setLook] = useState<Presentation>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Appearance>();
  const live = useRef(true);
  const edited = look !== undefined && stored !== undefined && !same(stored.draft, cleaned(look));
  const unpublished = stored !== undefined && !same(stored.published?.presentation, stored.draft);
  const sites = list?.installations.filter((installation) => installation.assistantID === assistant.assistantID) ?? [];

  async function load(): Promise<void> {
    const [appearance, installations] = await Promise.all([api.readAppearance(assistant.assistantID), api.listInstallations()]);
    if (!live.current) {
      return;
    }
    if (appearance.kind !== "ok" || installations.kind !== "ok") {
      const failed = [appearance, installations].find((outcome) => outcome.kind !== "ok");
      setLoadFailed(true);
      if (failed) {
        onNotice({ tone: "bad", text: outcomeText(failed) });
      }
      return;
    }
    setLoadFailed(false);
    setStored(appearance.value);
    setLook(appearance.value.draft);
    setList(installations.value);
  }

  useEffect(() => {
    live.current = true;
    if (isPublic) {
      void load();
    }
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (isShown && list) {
      void api.listInstallations().then((outcome) => {
        if (outcome.kind === "ok" && live.current) {
          setList(outcome.value);
        }
      });
    }
  }, [isShown]);

  useEffect(() => {
    onEdited(edited);
    return () => onEdited(false);
  }, [edited]);

  async function adopt(outcome: Outcome<Appearance>, done: string): Promise<Appearance | undefined> {
    if (outcome.kind === "ok") {
      setStored(outcome.value);
      setLook(outcome.value.draft);
      onNotice({ tone: "good", text: done });
      return outcome.value;
    }
    onNotice({ tone: "bad", text: outcomeText(outcome) });
    if (outcome.kind === "refused" && outcome.error === "appearanceChanged") {
      await load();
    }
    return undefined;
  }

  async function save(): Promise<Appearance | undefined> {
    if (!look || !stored) {
      return undefined;
    }
    const parsed = presentationSchema.safeParse(cleaned(look));
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])));
      onNotice({ tone: "bad", text: "Not saved. Correct what is marked in red." });
      return undefined;
    }
    setErrors({});
    if (!edited) {
      return stored;
    }
    setBusy(true);
    const saved = await adopt(await api.saveAppearance(assistant.assistantID, parsed.data, stored.updatedAt), "Draft saved. Visitors see it after you publish.");
    setBusy(false);
    return saved;
  }

  if (!isPublic) {
    return (
      <div className="assistant-tab">
        <NeedsPublic onCreatePublic={onCreatePublic} />
        {dock()}
      </div>
    );
  }
  if (!look || !stored || !list) {
    return (
      <div className="assistant-tab">
        {!loadFailed && <div className="placeholder" data-size="page" role="status" aria-label="Loading" />}
        {loadFailed && <p className="empty-state">The appearance could not be loaded. Open this tab again to try once more.</p>}
        {dock()}
      </div>
    );
  }
  const { limits, publicAccess } = assistant.document;
  let where = "It is not on a site yet.";
  if (sites.length > 0) {
    where = `Visitors of ${sites.map((site) => hostOf(site.siteOrigin)).join(", ")} will see this version.`;
  }
  let answers = "It is paused, so it does not answer yet.";
  if (publicAccess) {
    answers = "It answers them at once.";
  }
  const spending = `Its limits allow about ${formatCount(conversationsIn(limits.tokensPerDay ?? 0))} conversations a day and ${formatCount(conversationsIn(limits.tokensPerMonth ?? 0))} a month.`;
  let waiting = "Your changes are not saved.";
  if (!edited) {
    waiting = "Your saved draft is not published yet.";
  }
  const bar = (edited || unpublished) && (
    <DockBar title="Visitors do not see this yet" detail={waiting}>
      <button type="button" className="outline-button" disabled={busy || !edited} onClick={() => void save()}>
        Save draft
      </button>
      <button type="button" className="cta-button" disabled={busy} onClick={() => void save().then(setAsking)}>
        Publish
      </button>
    </DockBar>
  );
  return (
    <div className="assistant-tab">
      <div className="look-columns">
        <AppearanceFields look={look} errors={errors} disabled={busy} onChange={setLook} />
        <AppearancePreview panelBase={list.panelBase} look={cleaned(look)} />
      </div>
      {stored.published && (
        <p className="field-hint">
          Visitors see version {stored.published.version}, published {formatShortDateTime(stored.published.publishedAt)}.
        </p>
      )}
      {dock(bar)}
      {asking && (
        <ConfirmModal
          title="Publish this appearance?"
          text={`${where} ${answers} ${spending}`}
          actionLabel="Publish"
          isHarmless
          failure="It was not published. Read the message at the foot of the page."
          onConfirm={async () => {
            const published = await adopt(await api.publishAppearance(assistant.assistantID, asking.updatedAt), "Published. Reload your site to see it: the script on it does not change.");
            if (!published) {
              throw new Error("Not published");
            }
          }}
          onClose={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}
