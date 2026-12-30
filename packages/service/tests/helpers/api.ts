import { randomBytes } from "node:crypto";
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { parseKey } from "../../src/apiKeys.js";
import { operatorTokenHeader } from "../../src/authentication.js";
import { withMessageID } from "./messageIDs.js";
import { linkTestConsole } from "./onboarding.js";
import { serviceFetch } from "./sealed.js";

export const operatorToken = "operator-token-for-tests-0123456789abcdef";

export interface APIResponse<T> {
  status: number;
  headers: Headers;
  body: T;
}

export interface CreatedKey {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
  createdAt: string;
  lastUsedAt: string | null;
  key: string;
}

export interface CreatedOrganization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  createdAt: string;
}

export interface TestOrganization extends CreatedOrganization {
  enrollmentPrivateKey: string;
  apiKey: CreatedKey;
}

export interface TestAssistant {
  assistantID: string;
  createdAt: string;
  updatedAt: string;
  document: Record<string, unknown>;
  modelWithdrawal: { previousModelID: string; movedAt: string } | null;
}

export interface CallOptions {
  key?: string;
  operator?: string;
  origin?: string;
  body?: unknown;
  rawBody?: string;
}

export async function call<T = Record<string, unknown>>(serviceURL: string, method: string, path: string, options: CallOptions = {}): Promise<APIResponse<T>> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (options.key !== undefined) {
    headers.authorization = `Bearer ${options.key}`;
  }
  if (options.operator !== undefined) {
    headers[operatorTokenHeader] = options.operator;
  }
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  let body = options.rawBody;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
  }
  if (method === "POST" && path.endsWith("/turns") && body !== undefined) {
    body = withMessageID(body);
  }
  const response = await serviceFetch(`${serviceURL}${path}`, { method, headers, body });
  const text = await response.text();
  let parsed: unknown = undefined;
  if (text) {
    parsed = JSON.parse(text);
  }
  return { status: response.status, headers: response.headers, body: parsed as T };
}

export function testDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "dashboard-staging",
    prompt: { template: "You help the user of the {{plan}} plan.", variables: ["plan"] },
    model: "fake-model",
    limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2 },
    retentionMinutes: 60,
    allowedOrigins: ["https://app.example.com"],
    dictation: false,
    ...overrides,
  };
}

export function newClerkOrganizationID(): string {
  return `org_${randomBytes(12).toString("hex")}`;
}

export function publicDocument(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return testDocument({
    access: "noBackend",
    publicAccess: true,
    prompt: { template: "You help the visitors of the site.", variables: [] },
    limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, tokensPerDay: 50_000_000, tokensPerMonth: 500_000_000, concurrentTurns: 20, imagesPerMessage: 0, documentsPerMessage: 0 },
    ...overrides,
  });
}

export async function createTestOrganization(serviceURL: string, name = "Example", clerkOrganizationID?: string): Promise<TestOrganization> {
  const pair = generateEnrollmentKeyPair();
  const response = await call<CreatedOrganization>(serviceURL, "POST", "/v1/operator/organizations", {
    operator: operatorToken,
    body: { name, monthlyTokenLimit: 1_000_000_000, enrollmentPublicKey: pair.publicKey },
  });
  if (response.status !== 201) {
    throw new Error(`Creating an Organization answered ${response.status}`);
  }
  const { organizationID } = response.body;
  const enrolled = await enroll({ serviceURL, organizationID, privateKey: pair.privateKey, verification: "off" });
  if (clerkOrganizationID !== undefined) {
    await linkTestConsole(serviceURL, { organizationID, enrollmentPrivateKey: pair.privateKey }, clerkOrganizationID);
  }
  return { ...response.body, enrollmentPrivateKey: pair.privateKey, apiKey: enrolled.apiKey };
}

export async function createTestAssistant(serviceURL: string, key: string, document = testDocument()): Promise<TestAssistant> {
  const response = await call<TestAssistant>(serviceURL, "POST", "/v1/assistants", { key, body: document });
  if (response.status !== 201) {
    throw new Error(`Creating an Assistant answered ${response.status}`);
  }
  return response.body;
}

export async function createTestKey(serviceURL: string, key: string, body: Record<string, unknown>): Promise<CreatedKey> {
  const response = await call<CreatedKey>(serviceURL, "POST", "/v1/api-keys", { key, body });
  if (response.status !== 201) {
    throw new Error(`Creating an API key answered ${response.status}`);
  }
  return response.body;
}

export function secretOf(key: string): string {
  return parseKey(key)?.secret ?? "";
}
