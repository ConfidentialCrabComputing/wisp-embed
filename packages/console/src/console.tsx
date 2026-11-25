import {
  OrganizationProfile,
  Show,
  OrganizationSwitcher,
  SignIn,
  UserButton,
  useAuth,
  useOrganization,
} from "@clerk/react";
import { createManagementClient } from "@wisp-embed/sdk/managementClient";
import { useRef, useState } from "react";
import { OrganizationWorkspace } from "./organizationWorkspace.js";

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
}

export function Console(props: ConsoleProps) {
  return (
    <>
      <Show when="signed-out">
        <main className="sign-in">
          <SignIn routing="hash" />
        </main>
      </Show>
      <Show when="signed-in">
        <SignedInConsole {...props} />
      </Show>
    </>
  );
}

function SignedInConsole({ serviceURL, fetch }: ConsoleProps) {
  const { getToken } = useAuth();
  const { organization } = useOrganization();
  const organizationID = organization?.id;
  const [view, setView] = useState<"assistants" | "members">("assistants");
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
    <main className="empty">
      <h1>Choose an Organization</h1>
      <p>
        The Console manages one Organization at a time. Ask Wisp for an
        invitation if you have none.
      </p>
      <OrganizationSwitcher hidePersonal />
    </main>
  );
  if (organization) {
    content = (
      <div key={organization.id}>
        <div hidden={view !== "assistants"}>
          <OrganizationWorkspace
            createClient={() =>
              createManagementClient({
                serviceURL,
                getCredential,
                verification: verificationFor(serviceURL),
                fetch,
              })
            }
          />
        </div>
        <div hidden={view !== "members"} className="members">
          <OrganizationProfile routing="hash" />
        </div>
      </div>
    );
  }
  return (
    <div className="console">
      <header>
        <div className="brand">
          <strong>Wisp</strong>
          <span>Console</span>
        </div>
        <nav aria-label="Console">
          <button
            className="tab"
            aria-pressed={view === "assistants"}
            onClick={() => setView("assistants")}
          >
            Assistants
          </button>
          <button
            className="tab"
            aria-pressed={view === "members"}
            onClick={() => setView("members")}
          >
            Members
          </button>
          <OrganizationSwitcher hidePersonal />
          <UserButton />
        </nav>
      </header>
      {content}
    </div>
  );
}
