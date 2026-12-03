import {
  Show,
  OrganizationSwitcher,
  SignIn,
  useAuth,
  useOrganization,
} from "@clerk/react";
import { createManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useEffect, useRef, useState } from "react";
import { AccessBlocked } from "./accessBlocked.js";
import { accessRefusal } from "./accessRefusal.js";
import type { AccessRefusal } from "./accessRefusal.js";
import { ConsoleSidebar } from "./consoleSidebar.js";
import { CreateOrganization } from "./createOrganization.js";
import { SignOutButton } from "./organizationPicker.js";
import { SetupState } from "./setupState.js";
import { Copilot } from "./copilot.js";
import type { CopilotSettings } from "./copilot.js";
import { routeFor, routePath, useRoute } from "./consoleRoutes.js";
import { useMemberNames } from "./memberNames.js";
import { createManagementAPI } from "./managementAPI.js";
import { MembersScreen } from "./membersScreen.js";
import { OperatorConsole } from "./operatorConsole.js";
import { OrganizationConsole } from "./organizationConsole.js";

export const memberTokenTemplate = "wisp-embed-console";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function verificationFor(serviceURL: string): "off" | undefined {
  if (loopbackHosts.has(new URL(serviceURL).hostname)) {
    return "off";
  }
  return undefined;
}

function claimsOf(token: string): Record<string, unknown> {
  const [, payload = ""] = token.split(".");
  let claims: unknown;
  try {
    claims = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
  } catch {
    return {};
  }
  if (!claims || typeof claims !== "object") {
    return {};
  }
  return claims as Record<string, unknown>;
}

function tokenOrganizationID(token: string): unknown {
  const claims = claimsOf(token);
  const compact = claims.o;
  if (compact && typeof compact === "object" && "id" in compact) {
    return compact.id;
  }
  return claims.org_id;
}

export interface ConsoleProps {
  serviceURL: string;
  operatorOrganizationID?: string;
  fetch?: typeof globalThis.fetch;
  copilot?: CopilotSettings;
}

export function Console(props: ConsoleProps) {
  return (
    <>
      <Show when="signed-out">
        <main className="sign-in">
          <SignIn
            routing="hash"
            withSignUp
            fallbackRedirectUrl={window.location.pathname}
          />
        </main>
      </Show>
      <Show when="signed-in">
        <SignedInConsole {...props} />
      </Show>
    </>
  );
}

function SignedInConsole({
  serviceURL,
  operatorOrganizationID,
  fetch,
  copilot,
}: ConsoleProps) {
  const { getToken } = useAuth();
  const { organization } = useOrganization();
  const organizationID = organization?.id;
  const [blocked, setBlocked] = useState<{
    organizationID: string;
    refusal: AccessRefusal;
  }>();
  const [checked, setChecked] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [shownRoute, navigate] = useRoute(organizationID);
  const operator =
    organizationID !== undefined && organizationID === operatorOrganizationID;
  const route = routeFor(shownRoute, operator);
  const path = routePath(route);
  useEffect(() => {
    if (organizationID && path !== window.location.pathname) {
      const { search, hash } = window.location;
      window.history.replaceState(
        { organizationID },
        "",
        `${path}${search}${hash}`,
      );
    }
  }, [organizationID, path]);
  const memberName = useMemberNames();
  const tokens = useRef(getToken);
  tokens.current = getToken;
  const getCredential = async () => {
    const token = await tokens.current({
      template: memberTokenTemplate,
      organizationId: organizationID,
    });
    if (!token) {
      throw new Error("Clerk returned no Console token");
    }
    if (tokenOrganizationID(token) !== organizationID) {
      throw new Error(
        "Clerk returned a Console token for another Organization",
      );
    }
    return token;
  };
  const connection = {
    serviceURL,
    verification: verificationFor(serviceURL),
    fetch,
  };
  let content = (
    <section className="empty">
      <h1>Choose an Organization</h1>
      <p>
        The Console manages one Organization at a time. To start with Wisp,
        create an Organization.
      </p>
      <OrganizationSwitcher hidePersonal />
      <button className="cta-button" onClick={() => setCreating(true)}>
        Create an Organization
      </button>
      <SignOutButton />
    </section>
  );
  if (creating) {
    content = (
      <SetupState
        title="Create a Wisp Organization"
        lead="Four short steps, then Wisp approves the request."
      >
        <CreateOrganization
          connection={connection}
          onClose={() => setCreating(false)}
        />
      </SetupState>
    );
  }
  const createClient = () =>
    createManagementClient({
      serviceURL,
      getCredential,
      verification: verificationFor(serviceURL),
      fetch,
    });
  if (organization && operator) {
    content = (
      <div key={organization.id} className="console-view">
        <OperatorConsole route={route} createClient={createClient} />
        {route.view === "members" && <MembersScreen />}
      </div>
    );
  } else if (organization && blocked?.organizationID === organization.id) {
    content = (
      <AccessBlocked
        key={organization.id}
        refusal={blocked.refusal}
        clerkOrganizationID={organization.id}
        connection={connection}
        onCheckAgain={() => void checkAgain(organization.id)}
      />
    );
  } else if (organization) {
    content = (
      <div key={organization.id} className="console-view">
        <OrganizationConsole
          route={route}
          navigate={navigate}
          memberName={memberName}
          connection={connection}
          createClient={createClient}
          onBlocked={(refusal) =>
            setBlocked({ organizationID: organization.id, refusal })
          }
          onChecked={() => setChecked(organization.id)}
        />
        {copilot && (
          <Copilot
            settings={copilot}
            serviceURL={serviceURL}
            verification={verificationFor(serviceURL)}
            fetch={fetch}
            getCredential={getCredential}
            createClient={createClient}
            route={route}
            navigate={navigate}
          />
        )}
      </div>
    );
  }
  async function checkAgain(checkedID: string): Promise<void> {
    const client = createClient();
    const found: { refusal?: AccessRefusal } = {};
    const api = createManagementAPI(client, (outcome) => {
      found.refusal = accessRefusal(outcome) ?? found.refusal;
    });
    await api.readOrganization();
    client.close();
    if (found.refusal) {
      setBlocked({ organizationID: checkedID, refusal: found.refusal });
      return;
    }
    setChecked(checkedID);
    setBlocked(undefined);
  }
  const restricted =
    !organization || (!operator && blocked?.organizationID === organization.id);
  const checking = !operator && !restricted && checked !== organizationID;
  return (
    <div
      className="console"
      data-bar={restricted || undefined}
      data-checking={checking || undefined}
      aria-busy={checking || undefined}
    >
      {!restricted && (
        <ConsoleSidebar route={route} navigate={navigate} operator={operator} />
      )}
      <main className="console-main">
        <div className="console-content-card">{content}</div>
      </main>
    </div>
  );
}
