import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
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
}

export function copilotOrganization(
  enrollmentPublicKey: string,
): OperatorOrganization {
  return { name: "Wisp", monthlyTokenLimit: 50_000_000, enrollmentPublicKey };
}

export function copilotAssistant(consoleOrigin: string, realModel: boolean) {
  return copilotDocument([consoleOrigin], scriptedModel(realModel));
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
  return { organizationID, assistantID: assistant.assistantID, server };
}
