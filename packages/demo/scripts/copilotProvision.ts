import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { copilotToolDefinitions } from "../../console/src/copilotTools.js";
import { createOperatorOrganization, scriptedModel, send } from "./provision.js";
import type { OperatorOrganization } from "./provision.js";

export const copilotMarker = "You are the Wisp Console Copilot";

const copilotPrompt = `${copilotMarker}, the assistant inside the Wisp Embed Console. You talk with a Member of an Organization, who configures the Organization's Assistants, API keys and usage in the Console.

## Scope
- Help only with this Console: Assistants, API keys, usage and Members.
- You know nothing about the Organization until you call a tool. Call listAssistants, readUsage or listAPIKeys before any answer about them.
- To show a page, call navigate. To open one Assistant, call listAssistants, then openAssistant with its assistantID.
- You never change, create or delete anything.

## Style
- Short and precise. Quote names and numbers exactly as the tools return them.
- Reply in the Member's language.
- Write short paragraphs and "-" lists. Use **bold** for names and numbers. Never write tables or headings.
- A Contextual Update tells you which page the Member has open.`;

export interface CopilotProvisioned {
  assistantID: string;
  server: ServerClient;
}

export interface CopilotProvisionOptions {
  serviceURL: string;
  operatorToken: string;
  consoleOrigin: string;
  realModel: boolean;
}

export function copilotOrganization(
  enrollmentPublicKey: string,
): OperatorOrganization {
  return { name: "Wisp", monthlyTokenLimit: 50_000_000, enrollmentPublicKey };
}

export function copilotAssistant(consoleOrigin: string, realModel: boolean) {
  return {
    name: "Console Copilot",
    prompt: { template: copilotPrompt, variables: [] },
    model: scriptedModel(realModel),
    limits: { tokensPerEndUserPerDay: 2_000_000, concurrentTurnsPerEndUser: 2 },
    retentionMinutes: 60 * 24,
    allowedOrigins: [consoleOrigin],
    dictation: false,
    clientTools: copilotToolDefinitions,
  };
}

/*
 * Provisions Wisp's own Organization, which owns the Console Copilot: the
 * operator creates it without a Clerk link, its backend enrolls for an API
 * key, then creates the Copilot Assistant for the Console's origin.
 */
export async function provisionCopilot(
  options: CopilotProvisionOptions,
): Promise<CopilotProvisioned> {
  const pair = generateEnrollmentKeyPair();
  const organizationID = await createOperatorOrganization(
    options.serviceURL,
    options.operatorToken,
    copilotOrganization(pair.publicKey),
  );
  const enrolled = await enroll({
    serviceURL: options.serviceURL,
    organizationID,
    privateKey: pair.privateKey,
    name: "wisp-console-backend",
    verification: "off",
  });
  const server = createServerClient({
    serviceURL: options.serviceURL,
    apiKey: enrolled.apiKey.key,
    verification: "off",
  });
  const assistant = await send<{ assistantID: string }>(
    server,
    {
      method: "POST",
      path: "/v1/assistants",
      body: copilotAssistant(options.consoleOrigin, options.realModel),
    },
    201,
    "Creating the Console Copilot",
  );
  return { assistantID: assistant.assistantID, server };
}
