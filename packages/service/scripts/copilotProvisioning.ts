import { copilotDocument, copilotMarker } from "@wisp-embed/console/copilotAssistant";
import type { ServerClient } from "@usewisp/embed-server/serverClient";

interface CopilotSetupOptions {
  consoleOrigins: string[];
  assistantID?: string;
  model?: string;
}

export interface CopilotSetup {
  organizationID: string;
  assistantID: string;
  created: boolean;
}

async function answerOf<T>(server: ServerClient, method: string, path: string, expected: number, body?: unknown, conflict?: string): Promise<T> {
  const answer = await server.request({ method, path, body });
  if (!(answer instanceof Response)) {
    throw new Error(`${method} ${path} failed: ${answer.failure}`);
  }
  if (answer.status === 409 && conflict !== undefined) {
    throw new Error(conflict);
  }
  if (answer.status !== expected) {
    throw new Error(`${method} ${path} answered ${answer.status}: ${await answer.text()}`);
  }
  return (await answer.json()) as T;
}

/*
 * Creates the Console Copilot in the Organization of the API key, or replaces
 * the Copilot whose ID is given. It refuses to replace an Assistant that is
 * not a Copilot, so a wrong ID never overwrites a real Assistant. Without a
 * model, a new Copilot takes the service's default and a replaced one keeps
 * its own.
 */
export async function provisionCopilot(server: ServerClient, options: CopilotSetupOptions): Promise<CopilotSetup> {
  const { organizationID } = await answerOf<{ organizationID: string }>(server, "GET", "/v1/organization", 200);
  if (options.assistantID === undefined) {
    const created = await answerOf<{ assistantID: string }>(server, "POST", "/v1/assistants", 201, copilotDocument(options.consoleOrigins, options.model));
    return { organizationID, assistantID: created.assistantID, created: true };
  }
  const path = `/v1/assistants/${encodeURIComponent(options.assistantID)}`;
  const existing = await answerOf<{ updatedAt: string; document: { model: string; prompt: { template: string } } }>(server, "GET", path, 200);
  if (!existing.document.prompt.template.startsWith(copilotMarker)) {
    throw new Error(`The Assistant ${options.assistantID} is not a Console Copilot: nothing was replaced`);
  }
  const conflict = `The Assistant ${options.assistantID} changed during the setup: nothing was replaced. Run the setup again.`;
  await answerOf(server, "PUT", `${path}?ifUpdatedAt=${encodeURIComponent(existing.updatedAt)}`, 200, copilotDocument(options.consoleOrigins, options.model ?? existing.document.model), conflict);
  return { organizationID, assistantID: options.assistantID, created: false };
}
