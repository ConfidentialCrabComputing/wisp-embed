import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Appearance, Installation } from "@usewisp/embed-protocol/installation";
import type { Assistant } from "./assistantForm.js";
import { ConfirmModal } from "./confirmModal.js";
import { hostOf } from "./connectRequest.js";
import { CopyCode } from "./copyCode.js";
import { AssistantIDs, DeveloperNotes } from "./developerNotes.js";
import type { Notice } from "./editorDock.js";
import { Field } from "./formField.js";
import { InstallBanner } from "./installBanner.js";
import { originOf, ownPageOf } from "./installPreset.js";
import type { InstallationList } from "./installationsAPI.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { NeedsPublic } from "./needsPublic.js";
import { outcomeText } from "./outcomeText.js";
import { PublicAccessQuestion } from "./publicAccessQuestion.js";
import { useOnRefresh } from "./refresh.js";
import { Select } from "./select.js";
import { SiteScript } from "./siteScript.js";
import { hiddenAmong, useShops } from "./shownSites.js";
import { installState, siteState, siteStateLabels } from "./siteState.js";
import type { NextStep } from "./siteState.js";

export interface SitesTabProps {
  api: ManagementAPI;
  serviceURL: string;
  assistant: Assistant;
  isEdited: boolean;
  dock: ReactNode;
  onNotice: (notice: Notice | undefined) => void;
  onPublicAccess: (reviewed: Assistant, on: boolean) => Promise<void>;
  /** Receives the Assistant after a site address was added to it. */
  onAllowed: (newer: Assistant, origin: string) => void;
  onChanged: () => Promise<void>;
  onOpenAppearance: () => void;
  onCreatePublic: () => void;
}

interface Question {
  site: Installation;
  action: "disable" | "delete";
}

export function SitesTab({ api, serviceURL, assistant, isEdited, dock, onNotice, onPublicAccess, onAllowed, onChanged, onOpenAppearance, onCreatePublic }: SitesTabProps) {
  const isPublic = assistant.document.access === "noBackend";
  const [appearance, setAppearance] = useState<Appearance>();
  const [list, setList] = useState<InstallationList>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [chosenID, setChosenID] = useState<string>();
  const [isAdding, setIsAdding] = useState(false);
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Question>();
  const [reviewed, setReviewed] = useState<Assistant>();
  const live = useRef(true);
  const sites = list?.installations.filter((installation) => installation.assistantID === assistant.assistantID) ?? [];
  const site = sites.find((entry) => entry.installationID === chosenID) ?? sites[0];
  const shops = useShops(sites.map((entry) => entry.siteOrigin));
  const hidden = hiddenAmong(shops);

  async function load(): Promise<void> {
    const [look, installations] = await Promise.all([api.readAppearance(assistant.assistantID), api.listInstallations()]);
    if (!live.current) {
      return;
    }
    if (look.kind !== "ok" || installations.kind !== "ok") {
      const failed = [look, installations].find((outcome) => outcome.kind !== "ok");
      setLoadFailed(true);
      if (failed) {
        onNotice({ tone: "bad", text: outcomeText(failed) });
      }
      return;
    }
    setLoadFailed(false);
    setAppearance(look.value);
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
  useOnRefresh(() => {
    if (isPublic) {
      void load();
    }
  });

  async function finish(outcome: Outcome<unknown>, done: string): Promise<void> {
    if (outcome.kind !== "ok") {
      onNotice({ tone: "bad", text: outcomeText(outcome) });
      throw new Error("The change was not confirmed");
    }
    onNotice({ tone: "good", text: done });
    await Promise.all([load(), onChanged()]);
  }

  async function allow(origin: string): Promise<void> {
    const { allowedOrigins } = assistant.document;
    if (allowedOrigins.includes(origin)) {
      return;
    }
    const extended = await api.replaceAssistant(assistant.assistantID, { ...assistant.document, allowedOrigins: [...allowedOrigins, origin] }, assistant.updatedAt);
    if (extended.kind === "ok") {
      onAllowed(extended.value, origin);
    }
    await finish(extended, `${hostOf(origin)} is allowed.`);
  }

  async function act(work: () => Promise<void>): Promise<void> {
    setBusy(true);
    await work().catch(onChanged);
    setBusy(false);
  }

  async function add(): Promise<void> {
    const origin = originOf(address);
    if (!origin) {
      setAddressError("Enter the address of the site: https://…, or http://localhost with its port.");
      return;
    }
    setAddressError(undefined);
    await act(async () => {
      await allow(origin);
      const created = await api.createInstallation({ assistantID: assistant.assistantID, siteOrigin: origin });
      await finish(created, `${hostOf(origin)} is added. Copy its script.`);
      if (created.kind === "ok") {
        setChosenID(created.value.installationID);
      }
      setAddress("");
      setIsAdding(false);
    });
  }

  const enable = (entry: Installation) => act(async () => finish(await api.setInstallationActive(entry.installationID, true), `${hostOf(entry.siteOrigin)} is on.`));

  if (!isPublic) {
    return (
      <div className="assistant-tab">
        <NeedsPublic onCreatePublic={onCreatePublic}>
          <section className="page-section" aria-label="Integration settings">
            <h2>For your developers</h2>
            <p>Their code needs these two values, and an API key on your server.</p>
            <AssistantIDs serviceURL={serviceURL} assistantID={assistant.assistantID} />
          </section>
        </NeedsPublic>
        {dock}
      </div>
    );
  }
  if (!list || !appearance || !shops) {
    return (
      <div className="assistant-tab">
        {!loadFailed && (
          <>
            <div className="placeholder" data-size="banner" role="status" aria-label="Loading" />
            <div className="placeholder" data-size="script" />
          </>
        )}
        {loadFailed && <p className="empty-state">The sites could not be loaded. Select Refresh to try again.</p>}
        {dock}
      </div>
    );
  }
  const look = appearance.published?.presentation ?? appearance.draft;
  const state = installState(assistant, sites, appearance.published !== null, hidden);
  const takeStep = (step: NextStep) => {
    if (step === "publish") {
      onOpenAppearance();
    }
    if (step === "turnOn") {
      setReviewed(assistant);
    }
    if (step === "enable" && state.site) {
      void enable(state.site);
    }
    if (step === "allow" && state.site) {
      const { siteOrigin } = state.site;
      void act(() => allow(siteOrigin));
    }
  };
  const chosenState = site && siteState(site, assistant);
  let addLook = "outline-button";
  let addHint = "Only this exact address can show it. Add staging and production separately. The sites share the files and the spending limits, never the conversations.";
  if (!site) {
    addLook = "cta-button";
    addHint = "Only this exact address can show it. Add staging and production separately.";
  }
  return (
    <div className="assistant-tab">
      <InstallBanner state={state} isOpen={assistant.document.publicAccess === true} isBusy={busy} isEdited={isEdited} onNext={takeStep} onPause={() => setReviewed(assistant)} />
      {site && (
        <section className="page-section install-site" aria-label={site.siteOrigin}>
          <div className="site-heading">
            <h2>
              {(shops.has(site.siteOrigin) && "On") || "Script for"}{" "}
              {sites.length === 1 && hostOf(site.siteOrigin)}
              {sites.length > 1 && (
                <Select
                  inline
                  label="Site"
                  value={site.installationID}
                  options={sites.map((entry) => ({ value: entry.installationID, label: hostOf(entry.siteOrigin), detail: siteStateLabels[siteState(entry, assistant)] }))}
                  onChange={setChosenID}
                />
              )}
            </h2>
            {sites.length > 1 && chosenState && (
              <span className="state-pill" data-state={chosenState}>
                {siteStateLabels[chosenState]}
              </span>
            )}
          </div>
          {shops.has(site.siteOrigin) && <p>The Wisp extension put it on this WordPress site. You have nothing to paste.</p>}
          {!shops.has(site.siteOrigin) && <SiteScript key={site.installationID} site={site} panelBase={list.panelBase} isMain={!state.next} />}
          {look.ownPage && (
            <div>
              <p>Its own page, to share as a link or a QR code.</p>
              <CopyCode label="the link of the page" text={ownPageOf(site)} />
            </div>
          )}
        </section>
      )}
      {(!site || isAdding) && (
        <form
          className="page-section"
          noValidate
          aria-label="Add a site"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <h2>{(site && "Add another site") || "Add your site"}</h2>
          <div className="add-site">
            <Field label="Address of the site" error={addressError} hint={addHint}>
              <input value={address} autoFocus={isAdding} placeholder="https://shop.example" onChange={(event) => setAddress(event.target.value)} />
            </Field>
            <button type="submit" className={addLook} disabled={busy}>
              Add the site
            </button>
          </div>
        </form>
      )}
      {site && (
        <div className="site-actions">
          {!isAdding && (
            <button type="button" className="plain-button" onClick={() => setIsAdding(true)}>
              Add another site
            </button>
          )}
          {isAdding && (
            <button type="button" className="plain-button" onClick={() => setIsAdding(false)}>
              Cancel
            </button>
          )}
          <span>
            {site.active && (
              <button type="button" className="plain-button" disabled={busy} onClick={() => setAsking({ site, action: "disable" })}>
                Turn off on this site
              </button>
            )}
            {!site.active && (
              <button type="button" className="plain-button" disabled={busy} onClick={() => void enable(site)}>
                Turn on on this site
              </button>
            )}
            <button type="button" className="danger-text" disabled={busy} onClick={() => setAsking({ site, action: "delete" })}>
              Delete this site
            </button>
          </span>
        </div>
      )}
      <DeveloperNotes serviceURL={serviceURL} assistant={assistant} site={site} panelBase={list.panelBase} look={look} mayTurnOn={!isEdited && !busy} onTurnOn={() => setReviewed(assistant)} />
      {dock}
      {reviewed && <PublicAccessQuestion reviewed={reviewed} onConfirm={(on) => onPublicAccess(reviewed, on)} onClose={() => setReviewed(undefined)} />}
      {asking?.action === "disable" && (
        <ConfirmModal
          title={`Turn it off on ${hostOf(asking.site.siteOrigin)}?`}
          text="It stops there at the next message, also for visitors who have it open. Taking the script off the page would only hide it. Your other sites go on. Conversations stay, and an answer being written can still finish and count in your usage."
          actionLabel="Turn it off"
          failure="It was not turned off. Read the message at the foot of the page."
          onConfirm={async () => finish(await api.setInstallationActive(asking.site.installationID, false), `${hostOf(asking.site.siteOrigin)} is off.`)}
          onClose={() => setAsking(undefined)}
        />
      )}
      {asking?.action === "delete" && (
        <ConfirmModal
          title={`Delete ${hostOf(asking.site.siteOrigin)}?`}
          text="It stops there and its script no longer works. Visitors lose the way back to their conversations on this site, even if you add it again."
          actionLabel="Delete"
          failure="It was not deleted. Read the message at the foot of the page."
          onConfirm={async () => finish(await api.deleteInstallation(asking.site.installationID), `${hostOf(asking.site.siteOrigin)} is deleted.`)}
          onClose={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}
