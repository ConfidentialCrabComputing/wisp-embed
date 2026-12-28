import type { BackOfficeKey } from "@usewisp/embed-protocol/backOfficeKey";
import { useEffect, useRef, useState } from "react";
import { Allowance } from "./allowance.js";
import type { Assistant, Model } from "./assistantForm.js";
import { hostOf } from "./connectRequest.js";
import type { Route } from "./consoleRoutes.js";
import { formatCount } from "./formatting.js";
import { HouseStyleForm } from "./houseStyleForm.js";
import type { InstallationList } from "./installationsAPI.js";
import type { ManagementAPI, Usage, WispOrganization } from "./managementAPI.js";
import { NewInstallation } from "./newInstallation.js";
import { outcomeText } from "./outcomeText.js";
import { RefreshButton, useOnRefresh, useRefresh } from "./refresh.js";
import { hiddenAmong, useShops } from "./shownSites.js";
import { sitesOverview } from "./sitesOverview.js";
import type { SiteRow } from "./sitesOverview.js";
import { siteStateLabels } from "./siteState.js";

interface Loaded extends InstallationList {
  assistants: Assistant[];
  models: Model[];
  backOfficeKeys: BackOfficeKey[];
  usage: Usage | undefined;
  organization: WispOrganization | undefined;
}

const searchFrom = 6;

function UsedCell({ used, most, sharedWith }: Pick<SiteRow, "used" | "most" | "sharedWith">) {
  if (!most) {
    return <td className="site-used">{formatCount(used)}</td>;
  }
  const share = Math.min(1, used / most);
  return (
    <td className="site-used" data-tight={share >= 0.8 || undefined}>
      <span>
        {formatCount(used)} <small>of about {formatCount(most)}</small>
        {sharedWith > 0 && <small className="site-shared">Counted for all the sites of this assistant</small>}
      </span>
      <i aria-hidden="true">
        <i style={{ transform: `scaleX(${share})` }} />
      </i>
    </td>
  );
}

function SitesTable({ rows, navigate }: { rows: SiteRow[]; navigate: (route: Route) => void }) {
  return (
    <table className="site-table">
      <thead>
        <tr>
          <th>Site</th>
          <th>For visitors</th>
          <th>For the team</th>
          <th>With visitors this month</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ installation, assistant, state, staff, used, most, sharedWith }) => (
          <tr key={installation.installationID}>
            <td>
              <a href={installation.siteOrigin} target="_blank" rel="noreferrer">
                {hostOf(installation.siteOrigin)}
              </a>
              <small>{assistant?.document.name ?? "Deleted assistant"}</small>
            </td>
            <td>
              <button type="button" className="site-link" aria-label={`The assistant for visitors of ${hostOf(installation.siteOrigin)}`} onClick={() => navigate({ view: "sites", assistantID: installation.assistantID })}>
                <span className="state-pill" data-state={state}>
                  {siteStateLabels[state]}
                </span>
              </button>
            </td>
            <td>
              {staff && (
                <button type="button" className="site-link" aria-label={`The assistant for the team of ${hostOf(installation.siteOrigin)}`} onClick={() => navigate({ view: "instructions", assistantID: staff.assistantID })}>
                  <span className="state-pill" data-state="live">
                    Connected
                  </span>
                </button>
              )}
              {!staff && <span className="site-none">None</span>}
            </td>
            <UsedCell used={used} most={most} sharedWith={sharedWith} />
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/*
 * Every site of the Organization on one page, and what they share. An
 * Organization that looks after the sites of others works from here.
 */
export function InstallScreen({ api, navigate, tab = "install" }: { api: ManagementAPI; navigate: (route: Route) => void; tab?: "install" | "houseStyle" }) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [problem, setProblem] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const reads = useRef(0);
  const refresh = useRefresh();

  async function read(): Promise<void> {
    reads.current += 1;
    const mine = reads.current;
    const [installations, assistants, models, keys, usage, organization] = await Promise.all([api.listInstallations(), api.listAssistants(), api.listModels(), api.listBackOfficeKeys(), api.readUsage(), api.readOrganization()]);
    if (mine !== reads.current) {
      return;
    }
    if (installations.kind === "ok" && assistants.kind === "ok" && models.kind === "ok" && keys.kind === "ok") {
      setLoaded({
        ...installations.value,
        assistants: assistants.value,
        models: models.value,
        backOfficeKeys: keys.value,
        usage: (usage.kind === "ok" && usage.value) || undefined,
        organization: (organization.kind === "ok" && organization.value) || undefined,
      });
      setProblem(undefined);
      return;
    }
    const failed = [installations, assistants, models, keys].find((outcome) => outcome.kind !== "ok");
    if (failed) {
      setProblem(outcomeText(failed));
    }
  }

  useEffect(() => {
    void read();
    return () => {
      reads.current += 1;
    };
  }, [api]);
  useOnRefresh(() => void read());
  const connected = loaded?.installations.filter((entry) => entry.active && loaded.assistants.some((assistant) => assistant.document.access === "endUser" && assistant.document.allowedOrigins.includes(entry.siteOrigin)));
  const hidden = hiddenAmong(useShops(connected?.map((entry) => entry.siteOrigin) ?? []));

  if (loaded && creating) {
    return (
      <section className="single-screen install-screen" aria-label="New installation">
        <NewInstallation
          api={api}
          assistants={loaded.assistants}
          models={loaded.models}
          onCancel={() => setCreating(false)}
          onCreated={(installation) => {
            refresh();
            navigate({ view: "sites", assistantID: installation.assistantID });
          }}
        />
      </section>
    );
  }
  const rows = (loaded && sitesOverview({ ...loaded, hidden })) || [];
  const words = search.trim().toLowerCase();
  const shown = rows.filter(({ installation, assistant }) => `${installation.siteOrigin} ${assistant?.document.name}`.toLowerCase().includes(words));
  const models = loaded?.assistants.filter((assistant) => assistant.document.access === "noBackend") ?? [];
  const live = rows.filter((row) => row.state === "live").length;
  const waiting = rows.filter((row) => row.state === "preview").length;
  let sites = "sites answer";
  if (rows.length === 1) {
    sites = "site answers";
  }
  let summary = `${live} of ${rows.length} ${sites} visitors now.`;
  if (waiting > 0) {
    summary = `${summary} ${waiting} wait for their team to show it to visitors.`;
  }
  return (
    <section className="single-screen install-screen" aria-label="Sites">
      <div className="screen-heading">
        <h1>Sites</h1>
        <span>
          <RefreshButton />
          <button type="button" className="cta-button" disabled={!loaded} onClick={() => setCreating(true)}>
            Add a site
          </button>
        </span>
      </div>
      <nav className="page-tabs" aria-label="Sites">
        <button type="button" aria-current={(tab === "install" && "page") || undefined} onClick={() => navigate({ view: "install" })}>
          All sites
        </button>
        <button type="button" aria-current={(tab === "houseStyle" && "page") || undefined} onClick={() => navigate({ view: "houseStyle" })}>
          House style
        </button>
      </nav>
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {!loaded && !problem && <div className="placeholder" data-size="page" role="status" aria-label="Loading" />}
      {loaded && tab === "houseStyle" && (
        <>
          <p className="helper-text">For whoever looks after several sites: write once what all of them share.</p>
          <HouseStyleForm api={api} models={models} monthlyTokenLimit={loaded.organization?.monthlyTokenLimit} />
        </>
      )}
      {loaded && tab === "install" && rows.length === 0 && (
        <div className="empty-state">
          <strong>No sites yet</strong>
          <p>For a WordPress site, with or without a shop, install the Wisp extension there and press Connect to Wisp. For any other site, add it here and paste one script.</p>
        </div>
      )}
      {loaded && tab === "install" && rows.length > 0 && (
        <>
          {loaded.usage && <Allowance api={api} usage={loaded.usage} organization={loaded.organization} onAsked={refresh} />}
          <div className="site-tools">
            <p className="helper-text">{summary}</p>
            {rows.length >= searchFrom && <input type="search" aria-label="Find a site" placeholder="Find a site" value={search} onChange={(event) => setSearch(event.target.value)} />}
          </div>
          <SitesTable rows={shown} navigate={navigate} />
          {shown.length === 0 && <p className="helper-text">No site has “{search.trim()}” in its address or its name.</p>}
        </>
      )}
    </section>
  );
}
