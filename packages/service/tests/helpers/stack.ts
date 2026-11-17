import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { turnPath } from "@wisp-embed/protocol/turn";
import { createConversation } from "@wisp-embed/sdk/conversation";
import type { Conversation } from "@wisp-embed/sdk/conversation";
import type { ServiceConfig } from "../../src/config.js";
import type { LogRecord, LogSink } from "../../src/log.js";
import { startService } from "../../src/service.js";
import type { RunningService } from "../../src/service.js";
import { createTestAssistant, createTestOrganization, operatorToken } from "./api.js";
import type { TestAssistant, TestOrganization } from "./api.js";
import { clientID, startFakeProxy } from "./fakeProxy.js";
import type { FakeProxy } from "./fakeProxy.js";

export const databaseURL = process.env.TEST_DATABASE_URL ?? "postgres://wisp:wisp@127.0.0.1:5441/wisp_embed";

export const rootKey = randomBytes(32);

export const fixtureCataloguePath = fileURLToPath(new URL("../fixtures/catalogue.json", import.meta.url));

interface CatalogueFile {
  verdict: string;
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
  logs: LogRecord[];
  conversation: Conversation;
  sdkRequests: { url: string; headers: string }[];
  close: () => Promise<void>;
}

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
    oidcIssuer: fake.url,
    oidcClientID: clientID,
    proxyRefreshToken: fake.initialRefreshToken,
    stallTimeoutMs: 300,
    rootKey,
    operatorToken,
    allowUnauthenticatedTurns: true,
    ...overrides,
  };
}

export function postTurn(serviceURL: string, assistantID: string, body: string): Promise<Response> {
  return fetch(`${serviceURL}${turnPath(assistantID)}`, { method: "POST", headers: { "content-type": "application/json" }, body });
}

export function rawFrames(body: string): RawFrame[] {
  return body
    .trim()
    .split("\n\n")
    .map((frame) => {
      const [eventIDLine = "", dataLine = ""] = frame.split("\n");
      return { eventID: eventIDLine.slice("id: ".length), event: JSON.parse(dataLine.slice("data: ".length)) as RawFrame["event"] };
    });
}

export async function startStack(overrides: Partial<ServiceConfig> = {}, log?: LogSink): Promise<Stack> {
  const fake = await startFakeProxy();
  const logs: LogRecord[] = [];
  const service = await startService(serviceConfig(fake, overrides), log ?? ((record) => logs.push(record)));
  const organization = await createTestOrganization(service.url);
  const key = organization.bootstrapKey.key;
  const assistant = await createTestAssistant(service.url, key);
  logs.length = 0;
  const sdkRequests: Stack["sdkRequests"] = [];
  const recordingFetch: typeof fetch = async (input, init) => {
    sdkRequests.push({ url: String(input), headers: JSON.stringify(init?.headers ?? {}) });
    return fetch(input, init);
  };
  const conversation = createConversation({ serviceURL: service.url, assistantID: assistant.assistantID, fetch: recordingFetch });
  return {
    fake,
    service,
    organization,
    key,
    assistant,
    logs,
    conversation,
    sdkRequests,
    close: async () => {
      await service.close();
      await fake.close();
    },
  };
}

export async function waitFor(check: () => boolean): Promise<void> {
  for (let tries = 0; tries < 100 && !check(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
