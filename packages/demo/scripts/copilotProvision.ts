import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import { linkConsole } from "@usewisp/embed-server/onboarding";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";
import { copilotDocument } from "../../console/src/copilotAssistant.js";
import {
  createOperatorOrganization,
  scriptedModel,
  send,
} from "./provision.js";
import type { OperatorOrganization } from "./provision.js";

export interface CopilotProvisioned {
  organizationID: string;
  assistantID: string;
  server: ServerClient;
}

export interface CopilotProvisionOptions {
  serviceURL: string;
  operatorToken: string;
  consoleOrigin: string;
  realModel: boolean;
  clerkOrganizationID: string;
  memberUserID: string;
}

function copilotOrganization(
  enrollmentPublicKey: string,
): OperatorOrganization {
  return { name: "Wisp", monthlyTokenLimit: 50_000_000, enrollmentPublicKey };
}

export function copilotLink(
  clerkOrganizationID: string,
  memberUserID: string,
): { clerkOrganizationID: string; memberUserID: string } | undefined {
  if (!clerkOrganizationID || !memberUserID) {
    return undefined;
  }
  return { clerkOrganizationID, memberUserID };
}

export function copilotAssistant(consoleOrigin: string, realModel: boolean) {
  return copilotDocument([consoleOrigin], scriptedModel(realModel));
}

/*
 * Provisions Wisp's own Organization, which owns the Console Copilot: the
 * operator creates it, its backend enrolls for an API key, and the same key
 * links the Copilot's Clerk Organization and approves the named Member, as
 * a Turn needs a verified link. Without both, no link is made. Then the
 * backend creates the Copilot Assistant for the Console's origin.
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
  const link = copilotLink(options.clerkOrganizationID, options.memberUserID);
  if (link) {
    await linkConsole(
      {
        serviceURL: options.serviceURL,
        organizationID,
        privateKey: pair.privateKey,
        verification: "off",
      },
      link,
    );
  }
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
  return { organizationID, assistantID: assistant.assistantID, server };
}
