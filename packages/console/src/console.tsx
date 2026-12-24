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
import { readSiteRequest, useConnecting, useSiteRequest } from "./connectRequest.js";
import { ConsoleSidebar } from "./consoleSidebar.js";
import { CreateOrganization } from "./createOrganization.js";
import type { CreatedOrganization } from "./createdTimeline.js";
import { Field } from "./formField.js";
import { SettingUpShop } from "./connectScreen.js";
import { QuickSetup } from "./quickSetup.js";
import { useSelfServiceOffer } from "./selfService.js";
import type { Started } from "./selfService.js";
import type { Signing } from "./signedRequests.js";
import { JourneyBanner } from "./journeyBanner.js";
import type { JourneyStep } from "./journeyBanner.js";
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
import { verificationFor } from "./serviceVerification.js";
import { RefreshProvider } from "./refresh.js";
import { UnsavedEditsProvider } from "./unsavedEdits.js";
import { Splash } from "./splash.js";

export const memberTokenTemplate = "wisp-embed-console";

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

const approvalCheckMilliseconds = 30_000;

/** The sign-in can end on the first page of the Console: a waiting request goes on from there. */
function openSiteRequest() {
  const asked = readSiteRequest();
  if (asked && window.location.pathname === "/") {
    window.history.replaceState(window.history.state, "", `/${asked.kind}`);
  }
  return asked;
}

export function Console(props: ConsoleProps) {
  const { isLoaded, userId: userID } = useAuth();
  const [asked] = useState(openSiteRequest);
  const { serviceURL, fetch } = props;
  const offer = useSelfServiceOffer({ serviceURL, verification: verificationFor(serviceURL), fetch }, isLoaded && !userID && asked?.kind === "connect");
  if (!isLoaded) {
    return <Splash step={0} />;
  }
  return (
    <>
      <Show when="signed-out">
        <main className="sign-in" data-journey={(asked && true) || undefined}>
          {asked && !(offer.isReading && asked.kind === "connect") && <JourneyBanner asked={asked} step="signIn" isQuick={offer.monthlyTokenLimit !== undefined} />}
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
  const { createOrganization, setActive, userMemberships } = useOrganizationList({ userMemberships: true });
  const organizationID = organization?.id;
  const asked = useSiteRequest();
  const connecting = useConnecting();
  const [blocked, setBlocked] = useState<{
    organizationID: string;
    refusal: AccessRefusal;
  }>();
  const [checked, setChecked] = useState<string>();
  const [ready, setReady] = useState<string>();
  const [assistantSlot, setAssistantSlot] = useState<HTMLElement | null>(null);
  const [creating, setCreating] = useState(false);
  const [withKeyFiles, setWithKeyFiles] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [owner, setOwner] = useState<{ clerkOrganizationID: string; signing: Signing }>();
  const [linkingCLI, setLinkingCLI] = useState(false);
  const [isNewHere, setIsNewHere] = useState<boolean>();
  if (isNewHere === undefined && userMemberships?.isLoading !== true) {
    setIsNewHere((userMemberships?.data?.length ?? 0) === 0);
  }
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
  const getCredentialFor = async (clerkOrganizationID: string | undefined) => {
    const token = await tokens.current({
      template: memberTokenTemplate,
      organizationId: clerkOrganizationID,
    });
    if (!token) {
      throw new Error("Clerk returned no Console token");
    }
    if (tokenOrganizationID(token) !== clerkOrganizationID) {
      throw new Error(
        "Clerk returned a Console token for another Organization",
      );
    }
    return token;
  };
  const getCredential = () => getCredentialFor(organizationID);
  const connection = {
    serviceURL,
    verification: verificationFor(serviceURL),
    fetch,
  };
  const offer = useSelfServiceOffer(connection, isStarting || !organization || (blocked?.organizationID === organization.id && blocked.refusal === "organizationNotLinked"));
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
  function onStarted({ clerkOrganizationID, signing }: Started): void {
    setOwner({ clerkOrganizationID, signing });
    setIsStarting(false);
    setCreating(false);
    setBlocked(undefined);
  }
  const quickSetup = {
    connection,
    connecting,
    memberUserID: userID ?? "",
    openClerkOrganization: async (clerkOrganizationID: string) => {
      await setActive?.({ organization: clerkOrganizationID });
    },
    getCredential: getCredentialFor,
    onStart: () => setIsStarting(true),
    onStarted,
    onKeyFiles: () => {
      setIsStarting(false);
      setWithKeyFiles(true);
    },
  };
  let chooseTitle = "Choose an Organization";
  let chooseText =
    "The Console manages one Organization at a time. To start with Wisp, create an Organization.";
  if (connecting) {
    chooseTitle = "Is your company at Wisp already?";
    chooseText = `Wisp calls the space of your company an Organization. ${connecting.siteName} will belong to it. If you have one, choose it. If not, create it now.`;
  }
  let content = (
    <section className="empty">
      <h1>{chooseTitle}</h1>
      <p>{chooseText}</p>
      <OrganizationSwitcher hidePersonal />
      <button className="cta-button" onClick={() => setCreating(true)}>
        Create an Organization
      </button>
      {!connecting && (
        <p className="setup-footnote">
          Already set up Wisp with the CLI?{" "}
          <button className="text-button" onClick={() => setLinkingCLI(true)}>
            Link it
          </button>
        </p>
      )}
      <SignOutButton />
    </section>
  );
  let createLead = "Four short steps, then Wisp approves the request.";
  if (connecting) {
    createLead = `You do this once. Then you connect ${connecting.siteName}.`;
  }
  if (!organization && (connecting || creating) && !withKeyFiles && (offer.isReading || isNewHere === undefined)) {
    content = <div className="placeholder" data-size="page" role="status" aria-label="Loading" />;
  } else if (offer.monthlyTokenLimit !== undefined && !withKeyFiles && (creating || (connecting && isNewHere))) {
    content = <QuickSetup {...quickSetup} monthlyTokenLimit={offer.monthlyTokenLimit} clerkOrganization={newClerkOrganization} />;
  } else if (creating || withKeyFiles) {
    content = (
      <SetupState
        title="Create an Organization"
        lead={createLead}
      >
        <CreateOrganization
          connection={connection}
          link={async (name) => ({
            clerkOrganizationID: await newClerkOrganization(name),
            memberUserID: userID ?? "",
          })}
          onClose={() => {
            setCreating(false);
            setWithKeyFiles(false);
          }}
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
  const isSettingUp = owner !== undefined && asked?.kind === "connect" && !operator && route.view === "connect";
  if (!organization && isSettingUp && connecting) {
    content = <SettingUpShop request={connecting} monthlyTokenLimit={offer.monthlyTokenLimit} />;
  } else if (opening && !organization) {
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
    const isUnlinked = blocked.refusal === "organizationNotLinked" && !ownSetup && !withKeyFiles;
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
    if (isUnlinked && offer.isReading) {
      content = <div className="placeholder" data-size="page" role="status" aria-label="Loading" />;
    } else if (isUnlinked && offer.monthlyTokenLimit !== undefined) {
      content = <QuickSetup {...quickSetup} monthlyTokenLimit={offer.monthlyTokenLimit} fixedName={organization.name} clerkOrganization={async () => organization.id} />;
    }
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
          owner={(owner?.clerkOrganizationID === organization.id && owner.signing) || undefined}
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
  if (isStarting && offer.monthlyTokenLimit !== undefined) {
    content = <QuickSetup {...quickSetup} monthlyTokenLimit={offer.monthlyTokenLimit} fixedName={organization?.name} clerkOrganization={newClerkOrganization} />;
  }
  async function checkAgain(
    checkedID: string,
    onlyWhenOpen = false,
  ): Promise<void> {
    const client = createClient();
    const found: { refusal?: AccessRefusal } = {};
    const api = createManagementAPI(client, (outcome) => {
      found.refusal = accessRefusal(outcome) ?? found.refusal;
    });
    const read = await api.readOrganization();
    client.close();
    if (onlyWhenOpen && read.kind !== "ok") {
      return;
    }
    if (found.refusal) {
      setBlocked({ organizationID: checkedID, refusal: found.refusal });
      return;
    }
    setChecked(checkedID);
    setBlocked(undefined);
  }
  const refusal =
    (organization &&
      blocked?.organizationID === organization.id &&
      blocked.refusal) ||
    undefined;
  const waits =
    asked !== undefined &&
    !operator &&
    refusal !== undefined &&
    refusal !== "organizationNotLinked";
  const checkApproval = useRef<() => void>(undefined);
  checkApproval.current = () => {
    if (organizationID && document.visibilityState === "visible") {
      void checkAgain(organizationID, true);
    }
  };
  useEffect(() => {
    if (!waits) {
      return;
    }
    const timer = setInterval(
      () => checkApproval.current?.(),
      approvalCheckMilliseconds,
    );
    return () => clearInterval(timer);
  }, [waits]);
  const isQuick = offer.monthlyTokenLimit !== undefined && !withKeyFiles;
  let journeyStep: JourneyStep | undefined;
  if (asked && !operator) {
    if (waits) {
      journeyStep = "approval";
    } else if ((!organization || refusal) && !(asked.kind === "connect" && (isQuick || offer.isReading))) {
      journeyStep = "setUp";
    } else if (organization && !refusal && route.view !== asked.kind) {
      journeyStep = "elsewhere";
    }
  }
  let onContinue: (() => void) | undefined;
  if (asked && journeyStep === "elsewhere") {
    onContinue = () => navigate({ view: asked.kind });
  }
  const restricted =
    isStarting ||
    !organization || (!operator && blocked?.organizationID === organization.id);
  const opened = !operator && !restricted;
  const copilotShown = (opened && !isSettingUp && copilot) || undefined;
  const copilotOpen = copilotShown !== undefined && copilotHere;
  const copilotCovers = copilotOpen && floatingCopilot;
  let splashStep: number | undefined = undefined;
  if (isSettingUp) {
    splashStep = undefined;
  } else if (opened && checked !== organizationID) {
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
          data-bar={restricted || isSettingUp || undefined}
          data-journey={(asked && journeyStep !== "elsewhere") || undefined}
          data-copilot={copilotOpen || undefined}
          data-narrow={(!restricted && !isSettingUp && menuNarrow) || undefined}
          hidden={splashStep !== undefined}
        >
          {!restricted && !isSettingUp && (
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
            <div className="console-content-card">
              {asked && journeyStep && (
                <JourneyBanner
                  asked={asked}
                  step={journeyStep}
                  onContinue={onContinue}
                />
              )}
              {content}
            </div>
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
