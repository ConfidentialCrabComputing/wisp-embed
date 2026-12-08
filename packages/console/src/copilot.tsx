import { useEffect, useRef, useState } from "react";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { ManagementClient } from "@usewisp/embed-sdk/managementClient";
import type { Route } from "./consoleRoutes.js";
import { CopilotHandlers } from "./copilotHandlers.js";
import { CopilotPageContext } from "./copilotPageContext.js";
import { CopilotPanel } from "./copilotPanel.js";
import type { Proposal } from "./copilotProposals.js";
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
}

interface CopilotRuntimeProps extends CopilotProps {
  onClose: () => void;
}

export function copilotSettings(
  assistantID: string | undefined,
): CopilotSettings | undefined {
  if (!assistantID) {
    return undefined;
  }
  return { assistantID };
}

function CopilotRuntime({
  settings,
  serviceURL,
  verification,
  fetch = globalThis.fetch,
  createClient,
  route,
  navigate,
  onClose,
}: CopilotRuntimeProps) {
  const api = useRef<ManagementAPI>(undefined);
  const [proposals, setProposals] = useState<Proposal[]>([]);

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
      <CopilotHandlers api={currentAPI} navigate={navigate} propose={propose} />
      <CopilotPageContext route={route} />
      <CopilotPanel
        onClose={onClose}
        proposals={proposals}
        api={currentAPI}
        navigate={navigate}
        update={update}
      />
    </ConversationProvider>
  );
}

export function Copilot(props: CopilotProps) {
  const [open, setOpen] = useState(false);
  const [closed, setClosed] = useState(false);
  const launcher = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (closed) {
      launcher.current?.focus();
    }
  }, [closed]);

  if (open) {
    return (
      <CopilotRuntime
        {...props}
        onClose={() => {
          setOpen(false);
          setClosed(true);
        }}
      />
    );
  }
  return (
    <button
      ref={launcher}
      type="button"
      className="copilot-launcher cta-button"
      onClick={() => {
        setClosed(false);
        setOpen(true);
      }}
    >
      Ask the Copilot
    </button>
  );
}
