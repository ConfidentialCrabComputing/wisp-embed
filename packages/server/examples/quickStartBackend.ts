import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { enroll } from "@usewisp/embed-server/enrollment";
import { createServerClient } from "@usewisp/embed-server/serverClient";
import type { ServerClient } from "@usewisp/embed-server/serverClient";

export const serviceURL = "https://api.embed.usewisp.io";

export interface ReceivedKey {
  keyID: string;
  key: string;
  requestID: string;
}

interface ListedKey {
  keyID: string;
  name: string;
  createdByMember?: string | null;
}

async function expectStatus(answer: Response | { failure: string }, status: number, action: string): Promise<Response> {
  if (!(answer instanceof Response)) {
    throw new Error(`${action} failed: ${answer.failure}`);
  }
  if (answer.status !== status) {
    await answer.body?.cancel();
    throw new Error(`${action} failed with HTTP ${answer.status}`);
  }
  return answer;
}

async function revokeLostKeys(server: ServerClient, apiKeys: ListedKey[], lostRequestIDs: string[]): Promise<ListedKey[]> {
  const lost = apiKeys.filter((apiKey) => lostRequestIDs.some((requestID) => apiKey.name.endsWith(requestID.slice(0, 16))));
  for (const apiKey of lost) {
    await expectStatus(await server.request({ method: "DELETE", path: `/v1/api-keys/${apiKey.keyID}` }), 204, "Revoking a lost key");
  }
  return apiKeys.filter((apiKey) => !lost.includes(apiKey));
}

export async function enrollBackend(organizationID: string, privateKey: string, save: (received: ReceivedKey) => Promise<void>): Promise<ReceivedKey> {
  const enrolled = await enroll({ serviceURL, organizationID, privateKey, name: "acme-backend" });
  const received = { keyID: enrolled.apiKey.keyID, key: enrolled.apiKey.key, requestID: enrolled.requestID };
  await save(received);
  return received;
}

export async function checkOnlyKey(received: ReceivedKey, lostRequestIDs: string[] = []): Promise<ListedKey[]> {
  const server = createServerClient({ serviceURL, apiKey: received.key });
  try {
    const answer = await expectStatus(await server.request({ method: "GET", path: "/v1/api-keys" }), 200, "Listing the API keys");
    const { apiKeys } = (await answer.json()) as { apiKeys: ListedKey[] };
    const remaining = await revokeLostKeys(server, apiKeys, lostRequestIDs);
    const others = remaining.filter((apiKey) => apiKey.keyID !== received.keyID);
    if (others.some((apiKey) => typeof apiKey.createdByMember !== "string")) {
      throw new Error("The Organization holds a key this backend never received. Do not use it; ask for a new Organization.");
    }
    return others;
  } finally {
    server.close();
  }
}

export function helpAssistant(name: string, origin: string) {
  return {
    name,
    prompt: { template: "You help {{firstName}} use the Acme project tracker. Decline anything unrelated to it.", variables: ["firstName"] },
    model: "deepseek-v4-1-flash",
    limits: { tokensPerEndUserPerDay: 100000, concurrentTurnsPerEndUser: 1 },
    retentionMinutes: 60,
    allowedOrigins: [origin],
    dictation: true,
    clientTools: [
      {
        name: "createTask",
        description: "Creates a task in one project. The End User confirms it first.",
        parameters: {
          type: "object",
          properties: { projectID: { type: "string" }, title: { type: "string", minLength: 1, maxLength: 200 } },
          required: ["projectID", "title"],
          additionalProperties: false,
        },
        timeoutSeconds: 120,
      },
    ],
  };
}

export type AssistantDocument = ReturnType<typeof helpAssistant>;

export async function createAssistant(server: ServerClient, document: AssistantDocument): Promise<string> {
  const answer = await expectStatus(await server.request({ method: "POST", path: "/v1/assistants", body: document }), 201, "Creating the Assistant");
  const { assistantID } = (await answer.json()) as { assistantID: string };
  return assistantID;
}

export async function replaceAssistant(server: ServerClient, assistantID: string, document: AssistantDocument): Promise<void> {
  const answer = await expectStatus(await server.request({ method: "PUT", path: `/v1/assistants/${assistantID}`, body: document }), 200, "Saving the Assistant");
  await answer.body?.cancel();
}

export async function setUpAssistants(apiKey: string): Promise<{ staging: string; production: string }> {
  const server = createServerClient({ serviceURL, apiKey });
  try {
    const staging = await createAssistant(server, helpAssistant("help-staging", "https://staging.acme.example"));
    const production = await createAssistant(server, helpAssistant("help-production", "https://app.acme.example"));
    return { staging, production };
  } finally {
    server.close();
  }
}

export interface SignedInUser {
  userID: string;
  firstName: string;
}

export async function sessionTokenFor(server: ServerClient, assistantID: string, user: SignedInUser): Promise<SessionToken> {
  return server.mintSessionToken({ assistantID, endUserID: user.userID, promptVariables: { firstName: user.firstName } });
}

export async function answerSessionTokenRequest(server: ServerClient, assistantID: string, user: SignedInUser | undefined): Promise<Response> {
  if (!user) {
    return new Response(null, { status: 401 });
  }
  const token = await sessionTokenFor(server, assistantID, user);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
