import type { Installation } from "@usewisp/embed-protocol/installation";
import { useCopy } from "./clipboard.js";
import { hostOf } from "./connectRequest.js";
import { snippetOf } from "./installPreset.js";

const copyLabels: Record<string, string> = { Copy: "Copy the script" };

/** The script of one site and the way to check it. isMain says that copying is the next thing to do on the page. */
export function SiteScript({ site, panelBase, isMain }: { site: Installation; panelBase: string; isMain: boolean }) {
  const snippet = snippetOf(site, panelBase);
  const { label, copy } = useCopy(snippet);
  let look = "outline-button";
  if (isMain) {
    look = "cta-button";
  }
  return (
    <>
      <p>Paste it once in the footer of your site, just before the closing body tag, so that every page has it.</p>
      <div className="script">
        <pre>{snippet}</pre>
        <button type="button" className={look} onClick={() => void copy()}>
          {copyLabels[label] ?? label}
        </button>
      </div>
      <div className="check-row">
        <p>
          <strong>Then check it on the site.</strong> Your page opens with a small window that says what works.
        </p>
        <a className="outline-button" href={`${site.siteOrigin}/#wisp-check`} target="_blank" rel="noopener noreferrer">
          Open {hostOf(site.siteOrigin)}
        </a>
      </div>
    </>
  );
}
