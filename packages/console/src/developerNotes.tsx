import { useEffect, useState } from "react";
import type { Installation, Presentation } from "@usewisp/embed-protocol/installation";
import type { Assistant } from "./assistantForm.js";
import { CopyCode } from "./copyCode.js";
import { CopyID } from "./copyID.js";
import { Fold } from "./fold.js";
import { cspOf, pinnedSnippetOf } from "./installPreset.js";
import type { Release } from "./installPreset.js";
import { verificationFor } from "./serviceVerification.js";

export function integrationSnippet(serviceURL: string, assistantID: string): string {
  const options = [`  serviceURL: ${JSON.stringify(serviceURL)},`, `  assistantID: ${JSON.stringify(assistantID)},`];
  if (verificationFor(serviceURL) === "off") {
    options.push('  verification: "off",');
  }
  return ['import { createAssistantClient } from "@usewisp/embed-sdk/client";', "", "const client = createAssistantClient({", ...options, "});"].join("\n");
}

export function AssistantIDs({ serviceURL, assistantID }: { serviceURL: string; assistantID: string }) {
  return (
    <dl className="id-list">
      <div>
        <dt>Assistant ID</dt>
        <dd>
          <CopyID key={assistantID} value={assistantID} />
        </dd>
      </div>
      <div>
        <dt>Service URL</dt>
        <dd>
          <CopyID value={serviceURL} />
        </dd>
      </div>
    </dl>
  );
}

function SiteNotes({ site, panelBase, look }: { site: Installation; panelBase: string; look: Presentation }) {
  const [release, setRelease] = useState<Release>();
  useEffect(() => {
    const abort = new AbortController();
    fetch(`${panelBase}/embed/v1/release.json`, { signal: abort.signal })
      .then((answer) => answer.json() as Promise<Release>)
      .then(setRelease)
      .catch(() => undefined);
    return () => abort.abort();
  }, [panelBase]);
  return (
    <>
      <section>
        <h3>Open it from your own button, or place the block</h3>
        <p>The first attribute opens the Assistant from any element. The second one marks where the block goes.</p>
        <CopyCode label="the markup" text={'<button data-wisp-open>Ask a question</button>\n\n<div data-wisp-block></div>'} />
      </section>
      <section>
        <h3>Tell it more about the page</h3>
        <p>Call setContext after each change of page or variant. sendMessage only prepares a question: the visitor sends it.</p>
        <CopyCode label="the page context example" text={'Wisp.setContext({ product: "Orion M2", variant: "Kit" });\nWisp.sendMessage("Is this in stock?");'} />
      </section>
      <section>
        <h3>Try another format without publishing it</h3>
        <p>Add this to the address of a page of the site, then reload it. Use bubble, teaser, bar, side, block or search.</p>
        <CopyCode label="the address ending" text="#wisp-format=bar" />
      </section>
      <section>
        <h3>Content Security Policy</h3>
        <p>If the site has one, add these sources to it.</p>
        <CopyCode label="the policy" text={cspOf(site, panelBase)} />
      </section>
      {release && (
        <section>
          <h3>Pin one version of the script</h3>
          <p>Use this script in place of the one above. It never changes by itself: copy it again after each change of appearance.</p>
          <CopyCode label="the pinned script" text={pinnedSnippetOf(site, panelBase, look, release)} />
        </section>
      )}
    </>
  );
}

/** Everything that only a developer needs, in one closed block. */
export function DeveloperNotes({ serviceURL, assistant, site, panelBase, look, mayTurnOn, onTurnOn }: { serviceURL: string; assistant: Assistant; site: Installation | undefined; panelBase: string; look: Presentation; mayTurnOn: boolean; onTurnOn: () => void }) {
  return (
    <div className="folds">
      <Fold title="For developers" summary="Buttons, security policy, IDs">
        <div className="developer-notes">
          {site && <SiteNotes key={site.installationID} site={site} panelBase={panelBase} look={look} />}
          <section aria-label="Integration settings">
            <h3>Build your own interface with the SDK</h3>
            <AssistantIDs serviceURL={serviceURL} assistantID={assistant.assistantID} />
            <CopyCode label="the code" text={integrationSnippet(serviceURL, assistant.assistantID)} />
            {assistant.document.publicAccess !== true && (
              <div className="check-row">
                <p>It is paused: your code gets no answer until you turn it on. It works from the allowed addresses in Settings, with or without a site here.</p>
                <button type="button" className="outline-button" aria-label="Turn it on for your code" disabled={!mayTurnOn} onClick={onTurnOn}>
                  Turn it on
                </button>
              </div>
            )}
          </section>
        </div>
      </Fold>
    </div>
  );
}
