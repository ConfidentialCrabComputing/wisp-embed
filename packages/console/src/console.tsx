import {
  Show,
  OrganizationSwitcher,
  SignIn,
  useAuth,
  useOrganization,
  useOrganizationList,
} from "@clerk/react";
import { createManagementClient } from "@usewisp/embed-sdk/managementClient";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AccessBlocked } from "./accessBlocked.js";
import { accessRefusal } from "./accessRefusal.js";
import type { AccessRefusal } from "./accessRefusal.js";
import { ConsoleSidebar } from "./consoleSidebar.js";
import { CreateOrganization } from "./createOrganization.js";
import type { CreatedOrganization } from "./createdTimeline.js";
import { Field } from "./formField.js";
import { SignOutButton } from "./organizationPicker.js";
import { SetupState } from "./setupState.js";
import { Copilot, CopilotLauncher } from "./copilot.js";
import type { CopilotSettings } from "./copilot.js";
import { routeFor, routePath, useRoute } from "./consoleRoutes.js";
import { useMemberNames } from "./memberNames.js";
import type { PanelSide } from "./copilotPanel.js";
import { useMediaQuery } from "./mediaQuery.js";
import { usePageSlide, useSlideHold } from "./pageSlide.js";
import { createManagementAPI } from "./managementAPI.js";
import { MembersScreen } from "./membersScreen.js";
import { OperatorConsole } from "./operatorConsole.js";
import { OrganizationConsole } from "./organizationConsole.js";
import { RefreshProvider } from "./refresh.js";
import { UnsavedEditsProvider } from "./unsavedEdits.js";
import { Splash } from "./splash.js";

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
  const { isLoaded } = useAuth();
  if (!isLoaded) {
    return <Splash step={0} />;
  }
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
  const { getToken, userId: userID } = useAuth();
  const { organization } = useOrganization();
  const { createOrganization, setActive } = useOrganizationList();
  const organizationID = organization?.id;
  const [blocked, setBlocked] = useState<{
    organizationID: string;
    refusal: AccessRefusal;
  }>();
  const [checked, setChecked] = useState<string>();
  const [ready, setReady] = useState<string>();
  const [assistantSlot, setAssistantSlot] = useState<HTMLElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [linkingCLI, setLinkingCLI] = useState(false);
  const [opening, setOpening] = useState(false);
  const [setup, setSetup] = useState<{
    clerkOrganizationID: string;
    created?: CreatedOrganization;
  }>();
  const [copilotOpenFor, setCopilotOpenFor] = useState<string>();
  const [copilotKeptFor, setCopilotKeptFor] = useState<string>();
  const [menuChoice, setMenuChoice] = useState(false);
  const [copilotMenuNarrow, setCopilotMenuNarrow] = useState(true);
  const floatingCopilot = useMediaQuery("(max-width: 799px)");
  if (copilotKeptFor !== undefined && copilotKeptFor !== organizationID) {
    setCopilotKeptFor(undefined);
    setCopilotOpenFor(undefined);
  }
  const copilotHere =
    copilotOpenFor !== undefined && copilotOpenFor === organizationID;
  let menuNarrow = menuChoice;
  if (copilotHere) {
    menuNarrow = copilotMenuNarrow;
  }
  const pageSlide = usePageSlide(`${menuNarrow} ${copilotHere}`);
  const { measure } = pageSlide;
  const menuMotion = useSlideHold<true>();
  const copilotExit = useSlideHold<PanelSide>();
  const { hold: holdMenu, release: releaseMenu } = menuMotion;
  const { hold: holdExit, release: releaseExit } = copilotExit;
  const toggleCopilot = useCallback(() => {
    measure();
    let nextMenuNarrow = true;
    if (copilotHere) {
      nextMenuNarrow = menuChoice;
    }
    if (nextMenuNarrow === menuNarrow) {
      releaseMenu();
    } else {
      holdMenu(true);
    }
    if (copilotHere) {
      let side: PanelSide = "wide";
      if (menuNarrow) {
        side = "narrow";
      }
      holdExit(side);
      setCopilotOpenFor(undefined);
      return;
    }
    releaseExit();
    setCopilotMenuNarrow(true);
    setCopilotOpenFor(organizationID);
    setCopilotKeptFor(organizationID);
  }, [
    copilotHere,
    menuChoice,
    menuNarrow,
    organizationID,
    measure,
    holdMenu,
    releaseMenu,
    holdExit,
    releaseExit,
  ]);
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
  /*
   * For the person there is one Organization: the Clerk Organization is made
   * with the name they give, then opened once the Wisp Organization is
   * requested and linked to it (or, for the CLI, once it is made).
   */
  async function newClerkOrganization(name: string): Promise<string> {
    if (!createOrganization || !userID) {
      throw new Error("Clerk is not ready");
    }
    const made = await createOrganization({ name });
    return made.id;
  }
  function open(next: {
    clerkOrganizationID: string;
    created?: CreatedOrganization;
  }): void {
    setSetup(next);
    setOpening(true);
    void Promise.resolve(
      setActive?.({ organization: next.clerkOrganizationID }),
    )
      .catch(() => setSetup(undefined))
      .finally(() => setOpening(false));
  }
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
      <p className="setup-footnote">
        Already set up Wisp with the CLI?{" "}
        <button className="text-button" onClick={() => setLinkingCLI(true)}>
          Link it
        </button>
      </p>
      <SignOutButton />
    </section>
  );
  if (creating) {
    content = (
      <SetupState
        title="Create an Organization"
        lead="Four short steps, then Wisp approves the request."
      >
        <CreateOrganization
          connection={connection}
          link={async (name) => ({
            clerkOrganizationID: await newClerkOrganization(name),
            memberUserID: userID ?? "",
          })}
          onClose={() => setCreating(false)}
          onLeft={(target) =>
            open({ clerkOrganizationID: target.clerkOrganizationID })
          }
          onCreated={(created) => {
            if (created.clerkOrganizationID) {
              open({
                clerkOrganizationID: created.clerkOrganizationID,
                created,
              });
            }
          }}
        />
      </SetupState>
    );
  }
  if (linkingCLI) {
    content = (
      <SetupState
        title="Link your Wisp Organization"
        lead="Name it here, then sign the link with one of its passkeys or its enrollment key file."
      >
        <NameForLink
          onBack={() => setLinkingCLI(false)}
          onName={async (name) => {
            open({ clerkOrganizationID: await newClerkOrganization(name) });
            setLinkingCLI(false);
          }}
        />
      </SetupState>
    );
  }
  if (opening && !organization) {
    content = <p className="helper-text loading">Opening your Organization…</p>;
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
    const ownSetup =
      (setup?.clerkOrganizationID === organization.id && setup) || undefined;
    content = (
      <AccessBlocked
        key={organization.id}
        refusal={blocked.refusal}
        clerkOrganizationID={organization.id}
        connection={connection}
        onCheckAgain={() => void checkAgain(organization.id)}
        created={ownSetup?.created}
        startLinking={ownSetup !== undefined && !ownSetup.created}
      />
    );
  } else if (organization) {
    content = (
      <div key={organization.id} className="console-view">
        <OrganizationConsole
          serviceURL={serviceURL}
          route={route}
          assistantSlot={assistantSlot}
          navigate={navigate}
          memberName={memberName}
          connection={connection}
          createClient={createClient}
          onBlocked={(refusal) =>
            setBlocked({ organizationID: organization.id, refusal })
          }
          onChecked={() => setChecked(organization.id)}
          onReady={() => setReady(organization.id)}
        />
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
  const opened = !operator && !restricted;
  const copilotShown = (opened && copilot) || undefined;
  const copilotOpen = copilotShown !== undefined && copilotHere;
  const copilotCovers = copilotOpen && floatingCopilot;
  let splashStep: number | undefined = undefined;
  if (opened && checked !== organizationID) {
    splashStep = 1;
  } else if (opened && ready !== organizationID) {
    splashStep = 2;
  }
  return (
    <RefreshProvider>
      <UnsavedEditsProvider>
        {splashStep !== undefined && <Splash step={splashStep} />}
        <div
          ref={pageSlide.root}
          className="console"
          data-bar={restricted || undefined}
          data-copilot={copilotOpen || undefined}
          data-narrow={(!restricted && menuNarrow) || undefined}
          hidden={splashStep !== undefined}
        >
          {!restricted && (
            <ConsoleSidebar
              route={route}
              navigate={navigate}
              operator={operator}
              assistantSlot={setAssistantSlot}
              narrow={menuNarrow}
              moving={menuMotion.held === true}
              covered={copilotCovers}
              onToggleNarrow={() => {
                measure();
                releaseExit();
                holdMenu(true);
                setMenuChoice(!menuNarrow);
                setCopilotMenuNarrow(!menuNarrow);
              }}
              launcher={
                copilotShown &&
                splashStep === undefined && (
                  <CopilotLauncher
                    open={copilotOpen}
                    onToggle={toggleCopilot}
                  />
                )
              }
            />
          )}
          {copilotShown && copilotKeptFor === organizationID && (
            <Copilot
              key={organizationID}
              leaving={copilotExit.held}
              hidden={!copilotOpen && !copilotExit.held}
              settings={copilotShown}
              serviceURL={serviceURL}
              verification={verificationFor(serviceURL)}
              fetch={fetch}
              createClient={createClient}
              route={route}
              navigate={navigate}
              onClose={toggleCopilot}
            />
          )}
          <main
            className="console-main"
            data-slide="page"
            inert={copilotCovers}
          >
            <div className="console-content-card">{content}</div>
          </main>
        </div>
      </UnsavedEditsProvider>
    </RefreshProvider>
  );
}

function NameForLink({
  onBack,
  onName,
}: {
  onBack: () => void;
  onName: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (name.trim().length === 0) {
      setError("Write the name of your company or product.");
      return;
    }
    setError(undefined);
    setSending(true);
    try {
      await onName(name.trim());
    } catch {
      setError(
        "The Organization could not be created. Check your connection and try again.",
      );
      setSending(false);
    }
  }

  return (
    <form
      className="wizard-stage"
      aria-label="Name your Organization"
      onSubmit={(event) => void submit(event)}
    >
      <Field label="Organization name" error={error}>
        <input
          autoComplete="off"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <div className="actions">
        <button
          className="secondary-button"
          type="button"
          disabled={sending}
          onClick={onBack}
        >
          Back
        </button>
        <button className="cta-button" type="submit" disabled={sending}>
          {(sending && "Creating…") || "Continue"}
        </button>
      </div>
    </form>
  );
}
