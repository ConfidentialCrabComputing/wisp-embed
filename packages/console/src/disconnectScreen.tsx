import { useEffect, useState } from "react";
import { SiteHeader } from "./siteHeader.js";
import { disconnectedAddress, forgetSiteRequest, hostOf, openAddress, useSiteRequest } from "./connectRequest.js";
import type { DisconnectRequest } from "./connectRequest.js";
import { disconnectSite, readSiteLink } from "./disconnectSteps.js";
import type { SiteLink } from "./disconnectSteps.js";
import type { ManagementAPI } from "./managementAPI.js";
import "./connect.css";

type Part = "site" | "staff";

function stateOf(done: Part[], part: Part): string {
  if (done.includes(part)) {
    return "Stopped";
  }
  return "On";
}

/*
 * Ends the connection of the site whose extension opened the Console, after
 * one confirmation. Each part can be done again, so a failure only needs
 * another try.
 */
function DisconnectSite({ api, request, leave }: { api: ManagementAPI; request: DisconnectRequest; leave: (address: string) => void }) {
  const [link, setLink] = useState<SiteLink>();
  const [done, setDone] = useState<Part[]>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const work = async (run: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await run();
    } catch (error) {
      let text = "Wisp could not finish. Try again: it goes on from where it stopped.";
      if (error instanceof Error && error.message) {
        text = error.message;
      }
      setProblem(text);
    }
    setBusy(false);
  };
  const read = () => work(async () => setLink(await readSiteLink(api, request)));
  useEffect(() => void read(), [api]);
  const goBack = () => {
    forgetSiteRequest();
    leave(disconnectedAddress(request));
  };
  const disconnect = () =>
    work(async () => {
      await disconnectSite(api, request, (part) => setDone((parts) => [...parts, part]));
      goBack();
    });
  const missing = link !== undefined && !link.installation && !link.key;
  let label = `Disconnect ${request.siteName}`;
  if (busy) {
    label = "Disconnecting…";
  }
  if (problem) {
    label = "Try again";
  }
  return (
    <section className="single-screen connect-screen" aria-label="Disconnect your shop">
      <SiteHeader title={`Disconnect ${request.siteName}`} request={request} leave={leave} />
      {!link && !problem && <p className="helper-text loading">Looking for your shop…</p>}
      {missing && (
        <div className="message">
          <p>
            <strong>This Organization has no connection with {hostOf(request.siteOrigin)}.</strong> If your company has another Organization, choose it at the top of the menu. If not, the connection is already gone, and you can go back.
          </p>
        </div>
      )}
      {link && !missing && (
        <div className="connect-parts">
          <section>
            <h4>What stops</h4>
            <dl className="disconnect-parts">
              <div>
                <dt>The assistant on your site</dt>
                <dd data-stopped={done.includes("site") || undefined}>{stateOf(done, "site")}</dd>
                <dd>Visitors no longer see it. It stops answering those who have it open.</dd>
              </div>
              <div>
                <dt>The assistant of your team</dt>
                <dd data-stopped={done.includes("staff") || undefined}>{stateOf(done, "staff")}</dd>
                <dd>Nobody can open it any more. Someone who has it open now loses it within 15 minutes.</dd>
              </div>
            </dl>
            {link.otherSites.length > 0 && <p className="helper-text">The assistant goes on at {link.otherSites.map(hostOf).join(", ")}.</p>}
          </section>
          <section>
            <h4>What stays</h4>
            <ul>
              <li>In your shop: your prices, your stock, your orders and their history. Nothing is undone.</li>
              <li>At Wisp: the two assistants, turned off, with their settings. You can connect your shop again.</li>
            </ul>
          </section>
        </div>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      <div className="install-actions">
        {missing && (
          <button type="button" className="cta-button" onClick={goBack}>
            It is already gone, go back
          </button>
        )}
        {link && !missing && (
          <button type="button" className="danger-solid" disabled={busy} onClick={() => void disconnect()}>
            {label}
          </button>
        )}
        {!link && problem && (
          <button type="button" className="cta-button" disabled={busy} onClick={() => void read()}>
            Try again
          </button>
        )}
      </div>
    </section>
  );
}

export function DisconnectScreen({ api, leave = openAddress }: { api: ManagementAPI; leave?: (address: string) => void }) {
  const asked = useSiteRequest();
  if (asked?.kind !== "disconnect") {
    return (
      <section className="single-screen connect-screen" aria-label="Disconnect a site">
        <h2>Disconnect a site</h2>
        <p className="helper-text">Start from your shop: open the Wisp page of its back office, then press Disconnect.</p>
      </section>
    );
  }
  return <DisconnectSite api={api} request={asked.request} leave={leave} />;
}
