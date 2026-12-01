import {
  Show,
  OrganizationSwitcher,
  SignIn,
  useAuth,
  useOrganization,
} from "@clerk/react";
import { createManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useRef } from "react";
import { ConsoleSidebar } from "./consoleSidebar.js";
import { Copilot } from "./copilot.js";
import type { CopilotSettings } from "./copilot.js";
import { useRoute } from "./consoleRoutes.js";
import { MembersScreen } from "./membersScreen.js";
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

function SignedInConsole({ serviceURL, fetch, copilot }: ConsoleProps) {
  const { getToken } = useAuth();
  const { organization } = useOrganization();
  const organizationID = organization?.id;
  const [route, navigate] = useRoute(organizationID);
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
      throw new Error("Clerk returned a Console token for another Organization");
    }
    return token;
  };
  let content = (
    <section className="empty">
      <h1>Choose an Organization</h1>
      <p>
        The Console manages one Organization at a time. Ask Wisp for an
        invitation if you have none.
      </p>
      <OrganizationSwitcher hidePersonal />
    </section>
  );
  const createClient = () =>
    createManagementClient({
      serviceURL,
      getCredential,
      verification: verificationFor(serviceURL),
      fetch,
    });
  if (organization) {
    content = (
      <div key={organization.id} className="console-view">
        <OrganizationConsole
          route={route}
          navigate={navigate}
          createClient={createClient}
        />
        {route.view === "members" && <MembersScreen />}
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
  return (
    <div className="console">
      <ConsoleSidebar route={route} navigate={navigate} />
      <main className="console-main">
        <div className="console-content-card">{content}</div>
      </main>
    </div>
  );
}
