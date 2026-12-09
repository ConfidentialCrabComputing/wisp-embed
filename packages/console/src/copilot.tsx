import { useEffect, useRef, useState } from "react";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import type { Route } from "./consoleRoutes.js";
import { CopilotHandlers } from "./copilotHandlers.js";
import { CopilotPageContext } from "./copilotPageContext.js";
import { CopilotPanel } from "./copilotPanel.js";
import type { PanelSide } from "./copilotPanel.js";
import type { Proposal } from "./copilotProposals.js";
import sparkleIcon from "./icons/sparkle.svg";
import { createManagementAPI } from "./managementAPI.js";
import type { ManagementAPI } from "./managementAPI.js";

export interface CopilotSettings {
  assistantID: string;
}

export interface CopilotProps {
  settings: CopilotSettings;
  serviceURL: string;
  verification: "off" | undefined;
  fetch?: typeof globalThis.fetch;
  createClient: () => ManagementClient;
  route: Route;
  navigate: (route: Route) => void;
  onClose: () => void;
  leaving?: PanelSide;
  hidden?: boolean;
}

interface CopilotLauncherProps {
  open: boolean;
  onToggle: () => void;
}

export function copilotSettings(
  assistantID: string | undefined,
): CopilotSettings | undefined {
  if (!assistantID) {
    return undefined;
  }
  return { assistantID };
}

export function Copilot({
  settings,
  serviceURL,
  verification,
  fetch = globalThis.fetch,
  createClient,
  route,
  navigate,
  onClose,
  leaving,
  hidden,
}: CopilotProps) {
  const api = useRef<ManagementAPI>(undefined);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const readVersions = useRef(new Map<string, string>());
  const shown = useRef(false);
  const isShown = leaving === undefined && !hidden;

  useEffect(() => {
    shown.current = isShown;
  }, [isShown]);

  useEffect(() => {
    const client = createClient();
    api.current = createManagementAPI(client);
    return () => {
      api.current = undefined;
      client.close();
    };
  }, []);

  async function getSessionToken(): Promise<SessionToken> {
    const minted = await currentAPI().mintCopilotSessionToken();
    if (minted.kind === "refused") {
      throw new Error(
        `The service gave no Copilot Session Token (${minted.error})`,
      );
    }
    if (minted.kind !== "ok") {
      throw new Error("The service gave no Copilot Session Token");
    }
    return minted.value;
  }

  function currentAPI(): ManagementAPI {
    if (!api.current) {
      throw new Error("The Console is not connected yet.");
    }
    return api.current;
  }

  function navigateWhileShown(next: Route): void {
    if (!shown.current) {
      throw new Error(
        "The Member closed the Copilot, so the page did not change.",
      );
    }
    navigate(next);
  }

  function remember(assistantID: string, updatedAt: string): void {
    readVersions.current.set(assistantID, updatedAt);
  }

  function propose(proposal: Proposal): void {
    setProposals((current) => [...current, proposal]);
  }

  function update(proposal: Proposal): void {
    setProposals((current) =>
      current.map((entry) => {
        if (entry.proposalID === proposal.proposalID) {
          return proposal;
        }
        return entry;
      }),
    );
  }

  return (
    <ConversationProvider
      serviceURL={serviceURL}
      assistantID={settings.assistantID}
      getSessionToken={getSessionToken}
      verification={verification}
      fetch={fetch}
    >
      <CopilotHandlers
        api={currentAPI}
        navigate={navigateWhileShown}
        propose={propose}
        readVersions={readVersions.current}
      />
      <CopilotPageContext route={route} shown={isShown} />
      <CopilotPanel
        route={route}
        onClose={onClose}
        leaving={leaving}
        hidden={hidden}
        proposals={proposals}
        api={currentAPI}
        navigate={navigate}
        update={update}
        remember={remember}
      />
    </ConversationProvider>
  );
}

function pressedJ(event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase();
  if (/^[a-z]$/.test(key)) {
    return key === "j";
  }
  return event.code === "KeyJ";
}

const shortcut = (() => {
  if (/Mac|iPhone|iPad/.test(navigator.userAgent)) {
    return { keys: ["⌘", "J"], aria: "Meta+J" };
  }
  return { keys: ["Ctrl", "J"], aria: "Control+J" };
})();

export function CopilotLauncher({ open, onToggle }: CopilotLauncherProps) {
  const launcher = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);

  useEffect(() => {
    const focused = document.activeElement;
    const focusWasInPanel =
      !focused ||
      focused === document.body ||
      focused.closest(".copilot-panel") !== null;
    if (wasOpen.current && !open && focusWasInPanel) {
      launcher.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    function toggleOnShortcut(event: KeyboardEvent): void {
      if (
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector('[aria-modal="true"]')
      ) {
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        pressedJ(event)
      ) {
        event.preventDefault();
        onToggle();
      }
    }
    window.addEventListener("keydown", toggleOnShortcut);
    return () => window.removeEventListener("keydown", toggleOnShortcut);
  }, [onToggle]);

  return (
    <button
      ref={launcher}
      type="button"
      className="copilot-launcher"
      aria-label="Ask the Copilot"
      aria-describedby="copilot-launcher-description"
      aria-expanded={open}
      aria-keyshortcuts={shortcut.aria}
      onClick={onToggle}
    >
      <span className="copilot-launcher-title">
        <img src={sparkleIcon} alt="" />
        <span className="copilot-launcher-label">Copilot</span>
        <kbd>
          {shortcut.keys.map((key) => (
            <span key={key}>{key}</span>
          ))}
        </kbd>
      </span>
      <small id="copilot-launcher-description">
        Read your usage and keys, open a page, change an Assistant.
      </small>
    </button>
  );
}
