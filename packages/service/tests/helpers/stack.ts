import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { fileURLToPath } from "node:url";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { defaultChannelLimits } from "../../src/channelRoutes.js";
import { defaultEmbeddingModelDirectory } from "../../src/config.js";
import type { ServiceConfig } from "../../src/config.js";
import type { DocumentReader } from "../../src/documentChild.js";
import type { ServiceLogRecord, ServiceLogSink } from "../../src/log.js";
import { organizationBinding } from "../../src/memberTokens.js";
import { organizationBindingPurpose } from "../../src/organizations.js";
import { sweepRoute } from "../../src/retentionSweep.js";
import { deriveKey } from "../../src/rootKey.js";
import { startService } from "../../src/service.js";
import type { RunningService } from "../../src/service.js";
import { createTestAssistant, createTestOrganization, newClerkOrganizationID, operatorToken } from "./api.js";
import { memberAuthConfig } from "./memberTokens.js";
import { fakeQuoteSource } from "./fakeEnclave.js";
import type { TestAssistant, TestOrganization } from "./api.js";
import { isTitleRequest, serviceCredential, startFakeProxy } from "./fakeProxy.js";
import type { FakeProxy, RecordedRequest } from "./fakeProxy.js";
import { consoleOrigin, memberIssuer } from "./memberTokens.js";
import { passkeyRPID } from "./passkeys.js";
import { withMessageID } from "./messageIDs.js";
import { mintSessionToken, serviceFetch } from "./sealed.js";
import { defaultBrowserTokenIssuance } from "../../src/issuanceGate.js";

export const databaseURL = process.env.TEST_DATABASE_URL ?? "postgres://wisp:wisp@127.0.0.1:5441/wisp_embed";

export const rootKey = randomBytes(32);

export const fixtureCataloguePath = fileURLToPath(new URL("../fixtures/catalogue.json", import.meta.url));

interface CatalogueFile {
  verdict: string;
  outputTokens: number;
  models: Record<string, unknown>[];
}

export function fixtureCatalogue(): CatalogueFile {
  return JSON.parse(readFileSync(fixtureCataloguePath, "utf8")) as CatalogueFile;
}

export interface Stack {
  fake: FakeProxy;
  service: RunningService;
  organization: TestOrganization;
  key: string;
  assistant: TestAssistant;
  logs: ServiceLogRecord[];
  client: AssistantClient;
  conversation: Conversation;
  sdkRequests: { url: string; headers: string; body: string; responseHeaders: string }[];
  innerRequests: { method: string; path: string; headers: Record<string, string> }[];
  promptVariables: Record<string, string>;
  token: () => Promise<string>;
  close: () => Promise<void>;
}

export const endUserID = "end-user-7c1e";

export interface RawFrame {
  eventID: string;
  event: { seq: number; kind: string };
}

export function serviceConfig(fake: FakeProxy, overrides: Partial<ServiceConfig> = {}): ServiceConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    databaseURL,
    proxyURL: fake.url,
    modelCataloguePath: fixtureCataloguePath,
    proxyServiceCredential: serviceCredential,
    stallTimeoutMs: 300,
    turnMaxMs: 20_000,
    retentionSweepMs: 60_000,
    channelLimits: defaultChannelLimits,
    organizationRequestAttempts: { perSecond: 1000, burst: 1000, maxPendingQuotes: 100 },
    browserTokenIssuance: defaultBrowserTokenIssuance,
    dstackEndpoint: undefined,
    rootKey,
    operatorToken,
    proxyAttestation: "off",
    embeddingModelDirectory: defaultEmbeddingModelDirectory,
    knowledgeMinScore: 0.82,
    knowledgeCacheBytes: 512 * 1024 * 1024,
    transcription: { modelID: "whisper-large-v3", provider: "redpill", upstreamModel: "openai/whisper-large-v3", timeoutMs: 5_000 },
    memberAuth: memberAuthConfig("http://127.0.0.1:1/jwks"),
    realtimeTranscription: { modelID: "voxtral-mini-4b-realtime", provider: "tinfoil", upstreamModel: "voxtral-mini-4b-realtime" },
    passkeys: { rpID: passkeyRPID, origins: [consoleOrigin] },
    ...overrides,
  };
}

export async function unlinkClerkOrganization(organizationID: string, url = databaseURL): Promise<void> {
  const database = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await database.query("UPDATE organizations SET clerk_organization_id = NULL, clerk_binding = NULL WHERE organization_id = $1", [organizationID]);
  } finally {
    await database.end();
  }
}

async function linkOrganization(database: Pick<pg.Pool, "query">, organizationID: string, clerkOrganizationID: string, binding?: Buffer): Promise<void> {
  const bindingKey = deriveKey(rootKey, organizationBindingPurpose);
  await database.query("UPDATE organizations SET clerk_organization_id = $2, clerk_binding = $3 WHERE organization_id = $1", [
    organizationID,
    clerkOrganizationID,
    binding ?? organizationBinding(bindingKey, memberIssuer, clerkOrganizationID, organizationID),
  ]);
}

export interface OrganizationLinker {
  link: (organizationID: string, clerkOrganizationID?: string) => Promise<void>;
  unlink: (organizationID: string) => Promise<void>;
  holder: (clerkOrganizationID: string) => Promise<string | undefined>;
  close: () => Promise<void>;
}

export function createOrganizationLinker(url = databaseURL, connections = 4): OrganizationLinker {
  const database = new pg.Pool({ connectionString: url, max: connections });
  database.on("error", () => undefined);
  return {
    link: (organizationID, clerkOrganizationID = newClerkOrganizationID()) => linkOrganization(database, organizationID, clerkOrganizationID),
    unlink: async (organizationID) => {
      await database.query("UPDATE organizations SET clerk_organization_id = NULL, clerk_binding = NULL WHERE organization_id = $1", [organizationID]);
    },
    holder: async (clerkOrganizationID) => {
      const rows = await database.query<{ organizationID: string }>('SELECT organization_id AS "organizationID" FROM organizations WHERE clerk_organization_id = $1', [clerkOrganizationID]);
      return rows.rows[0]?.organizationID;
    },
    close: () => database.end(),
  };
}

export async function linkClerkOrganization(organizationID: string, binding?: Buffer, url = databaseURL): Promise<string> {
  const clerkOrganizationID = newClerkOrganizationID();
  const database = new pg.Pool({ connectionString: url, max: 1 });
  try {
    await linkOrganization(database, organizationID, clerkOrganizationID, binding);
  } finally {
    await database.end();
  }
  return clerkOrganizationID;
}

export function startTestService(config: ServiceConfig, log: ServiceLogSink = () => undefined, onInnerRequest?: (request: Request) => void, readDocument?: DocumentReader): Promise<RunningService> {
  return startService(config, log, { quoteSource: fakeQuoteSource(), onInnerRequest, readDocument });
}

export function postTurn(serviceURL: string, path: string, body: string, token: string, headers: Record<string, string> = {}): Promise<Response> {
  return serviceFetch(`${serviceURL}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...headers }, body: withMessageID(body) });
}

export function modelRequests(fake: FakeProxy): RecordedRequest[] {
  return fake.requests.filter((request) => request.path === "/v1/chat/completions" && !isTitleRequest(request.body));
}

export async function createConversationFor(serviceURL: string, apiKey: string, assistantID: string): Promise<{ client: AssistantClient; conversation: Conversation }> {
  const client = createAssistantClient({ serviceURL, assistantID, getSessionToken: tokenSource(serviceURL, apiKey, assistantID), verification: "off" });
  return { client, conversation: client.startConversation() };
}

export function tokenSource(serviceURL: string, apiKey: string, assistantID: string): () => Promise<SessionToken> {
  return () => mintSessionToken({ serviceURL, apiKey, assistantID, endUserID });
}

export function rawFrames(body: string): RawFrame[] {
  return body
    .trim()
    .split("\n\n")
    .filter((frame) => !frame.startsWith(":"))
    .map((frame) => {
      const [eventIDLine = "", dataLine = ""] = frame.split("\n");
      return { eventID: eventIDLine.slice("id: ".length), event: JSON.parse(dataLine.slice("data: ".length)) as RawFrame["event"] };
    });
}

export async function startStack(overrides: Partial<ServiceConfig> = {}, log?: ServiceLogSink, options: { readDocument?: DocumentReader } = {}): Promise<Stack> {
  const fake = await startFakeProxy();
  const logs: ServiceLogRecord[] = [];
  const collect: ServiceLogSink = (record) => {
    if (record.route !== sweepRoute) {
      logs.push(record);
    }
  };
  const innerRequests: Stack["innerRequests"] = [];
  const service = await startTestService(serviceConfig(fake, overrides), log ?? collect, (request) => {
    innerRequests.push({ method: request.method, path: new URL(request.url).pathname, headers: Object.fromEntries(request.headers) });
  }, options.readDocument);
  const organization = await createTestOrganization(service.url);
  await linkClerkOrganization(organization.organizationID, undefined, overrides.databaseURL ?? databaseURL);
  const key = organization.apiKey.key;
  const assistant = await createTestAssistant(service.url, key);
  logs.length = 0;
  const sdkRequests: Stack["sdkRequests"] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    const recorded = { url: String(input), headers: JSON.stringify(init?.headers ?? {}), body: String(init?.body ?? ""), responseHeaders: "" };
    sdkRequests.push(recorded);
    const response = await fetch(input, init);
    recorded.responseHeaders = JSON.stringify(Object.fromEntries(response.headers));
    return response;
  };
  const promptVariables: Record<string, string> = { plan: "pro" };
  const mint = () => mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID: assistant.assistantID, endUserID, promptVariables });
  const client = createAssistantClient({ serviceURL: service.url, assistantID: assistant.assistantID, getSessionToken: mint, fetch: recordingFetch, verification: "off" });
  await client.capabilities();
  const conversation = client.startConversation();
  logs.length = 0;
  sdkRequests.length = 0;
  return {
    fake,
    service,
    organization,
    key,
    assistant,
    logs,
    client,
    conversation,
    sdkRequests,
    innerRequests,
    promptVariables,
    token: async () => (await mint()).token,
    close: async () => {
      client.close();
      await service.close();
      await fake.close();
    },
  };
}

export async function waitFor(check: () => boolean | Promise<boolean>, attempts = 100): Promise<void> {
  for (let tries = 0; tries < attempts; tries += 1) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("waitFor: condition not met");
}
