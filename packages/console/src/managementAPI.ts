import type { Passkey } from "@usewisp/embed-protocol/passkeys";
import {
  copilotSessionTokenPath,
  sessionTokenSchema,
} from "@usewisp/embed-protocol/sessionToken";
import type { SessionToken } from "@usewisp/embed-protocol/sessionToken";
import type {
  ManagementClient,
  ManagementRequest,
} from "@usewisp/embed-sdk/managementClient";
import type {
  Assistant,
  AssistantDocument,
  Issue,
  Model,
} from "./assistantForm.js";
import { houseStyleAPI } from "./houseStyleAPI.js";
import type { HouseStyleAPI } from "./houseStyleAPI.js";
import { installationsAPI } from "./installationsAPI.js";
import type { InstallationsAPI } from "./installationsAPI.js";
import { usageGroupsAPI } from "./usageGroupsAPI.js";
import type { UsageGroupsAPI } from "./usageGroupsAPI.js";

export type Outcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "invalid"; issues: Issue[] }
  | { kind: "refused"; status: number; error: string }
  | { kind: "unknown" };

export interface KnowledgeFile {
  fileID: string;
  name: string;
  mediaType: string;
  bytes: number;
  state: "indexing" | "indexed" | "failed";
  passageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeBase {
  revision: number;
  files: KnowledgeFile[];
}

export interface KnowledgeUpload {
  name: string;
  mediaType: string;
  content: string;
}

export interface APIKey {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
  createdByMember: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  state: "active" | "pending";
  pendingUntil: string | null;
}

export interface RequestedAPIKey extends APIKey {
  state: "pending";
  pendingUntil: string;
}

export interface APIKeyRequest {
  name: string;
  assistantIDs: string[] | null;
}

export interface Usage {
  month: string;
  organization: {
    monthlyTokenLimit: number;
    usedTokens: number;
    remainingTokens: number;
  };
  assistants: {
    assistantID: string;
    inputTokens: number;
    cachedInputTokens: number;
    outputTokens: number;
    dictatedSeconds: number;
  }[];
  assistantBudgets?: AssistantBudget[];
  unavailableAssistantBudgets?: string[];
}

export interface TokenBudget {
  limit: number;
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number;
  resetsAt: string;
}

export interface AssistantBudget {
  assistantID: string;
  day: TokenBudget | null;
  month: TokenBudget | null;
  concurrentTurns: { limit: number; running: number } | null;
  organizationBindsFirst: boolean;
}

export interface UsageReportTotals {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  dictatedSeconds: number;
  records: number;
  estimatedRecords: number;
  unpricedRecords: number;
  costUSD: number;
}

export interface UsagePeriod {
  from: string;
  to: string;
  granularity: "hour" | "day" | "week" | "month";
}

export interface UsageReport extends UsagePeriod {
  organization: UsageReportTotals;
  rows: (UsageReportTotals & {
    bucket: string;
    assistantID: string;
    modelID: string;
  })[];
}

export interface WispOrganization {
  organizationID: string;
  name: string;
  monthlyTokenLimit: number;
  hasRecoveryKey: boolean;
  hasPasskeys: boolean;
  selfService: boolean;
  passkeyOwned: boolean;
  limitRequestedAt: string | null;
}

export interface ManagementAPI extends UsageGroupsAPI, InstallationsAPI, HouseStyleAPI {
  listAssistants: () => Promise<Outcome<Assistant[]>>;
  readAssistant: (assistantID: string) => Promise<Outcome<Assistant>>;
  listModels: () => Promise<Outcome<Model[]>>;
  createAssistant: (document: AssistantDocument) => Promise<Outcome<Assistant>>;
  replaceAssistant: (
    assistantID: string,
    document: AssistantDocument,
    ifUpdatedAt?: string,
  ) => Promise<Outcome<Assistant>>;
  setPublicAccess: (
    assistantID: string,
    publicAccess: boolean,
    ifUpdatedAt?: string,
  ) => Promise<Outcome<Assistant>>;
  checkAssistant: (document: AssistantDocument) => Promise<Outcome<void>>;
  listFiles: (assistantID: string) => Promise<Outcome<KnowledgeBase>>;
  uploadFile: (
    assistantID: string,
    fileID: string,
    upload: KnowledgeUpload,
  ) => Promise<Outcome<KnowledgeFile>>;
  deleteFile: (assistantID: string, fileID: string) => Promise<Outcome<void>>;
  listAPIKeys: () => Promise<Outcome<APIKey[]>>;
  requestAPIKey: (request: APIKeyRequest) => Promise<Outcome<RequestedAPIKey>>;
  revokeAPIKey: (keyID: string) => Promise<Outcome<void>>;
  readUsage: () => Promise<Outcome<Usage>>;
  readUsageReport: (period: UsagePeriod) => Promise<Outcome<UsageReport>>;
  readOrganization: () => Promise<Outcome<WispOrganization>>;
  listApprovedMembers: () => Promise<Outcome<string[]>>;
  listPasskeys: () => Promise<Outcome<Passkey[]>>;
  mintCopilotSessionToken: () => Promise<Outcome<SessionToken>>;
}

function knowledgeBasePath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/knowledge-base`;
}

function guarded(path: string, ifUpdatedAt: string | undefined) {
  if (ifUpdatedAt === undefined) {
    return path;
  }
  return `${path}?${new URLSearchParams({ ifUpdatedAt }).toString()}`;
}

function replacePath(assistantID: string, ifUpdatedAt: string | undefined) {
  return guarded(`/v1/assistants/${encodeURIComponent(assistantID)}`, ifUpdatedAt);
}

function publicAccessPath(assistantID: string, ifUpdatedAt: string | undefined) {
  return guarded(`/v1/assistants/${encodeURIComponent(assistantID)}/public-access`, ifUpdatedAt);
}

function filePath(assistantID: string, fileID: string): string {
  return `${knowledgeBasePath(assistantID)}/files/${encodeURIComponent(fileID)}`;
}

function nothing(): void {}

const uncertainFailures = new Set([
  "requestRejected",
  "responseLost",
  "streamBroken",
]);

export async function send<T>(
  client: Pick<ManagementClient, "request">,
  request: ManagementRequest,
  read: (body: unknown) => T,
  expectsBody = true,
): Promise<Outcome<T>> {
  let answer: Awaited<ReturnType<ManagementClient["request"]>>;
  try {
    answer = await client.request(request);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      return { kind: "unknown" };
    }
    return { kind: "refused", status: 0, error: "credentialUnavailable" };
  }
  if (!(answer instanceof Response)) {
    if (uncertainFailures.has(answer.failure)) {
      return { kind: "unknown" };
    }
    return { kind: "refused", status: 0, error: answer.failure };
  }
  if (answer.status === 204 && !expectsBody) {
    return { kind: "ok", value: read(undefined) };
  }
  let body: unknown;
  try {
    body = await answer.json();
  } catch {
    if (answer.ok) {
      return { kind: "unknown" };
    }
    return {
      kind: "refused",
      status: answer.status,
      error: "unreadableResponse",
    };
  }
  const shaped = body as { error?: string; issues?: Issue[] };
  if (
    answer.status === 400 &&
    shaped.error === "invalidRequest" &&
    Array.isArray(shaped.issues)
  ) {
    return { kind: "invalid", issues: shaped.issues };
  }
  if (!answer.ok) {
    return {
      kind: "refused",
      status: answer.status,
      error: shaped.error ?? "failed",
    };
  }
  return { kind: "ok", value: read(body) };
}

export function createManagementAPI(
  client: Pick<ManagementClient, "request">,
  onOutcome: (outcome: Outcome<unknown>) => void = nothing,
): ManagementAPI {
  async function call<T>(
    request: ManagementRequest,
    read: (body: unknown) => T,
    expectsBody = true,
  ): Promise<Outcome<T>> {
    const outcome = await send(client, request, read, expectsBody);
    onOutcome(outcome);
    return outcome;
  }
  return {
    listAssistants: () =>
      call(
        { method: "GET", path: "/v1/assistants" },
        (body) => (body as { assistants: Assistant[] }).assistants,
      ),
    readAssistant: (assistantID) =>
      call(
        {
          method: "GET",
          path: `/v1/assistants/${encodeURIComponent(assistantID)}`,
        },
        (body) => body as Assistant,
      ),
    listModels: () =>
      call(
        { method: "GET", path: "/v1/models" },
        (body) => (body as { models: Model[] }).models,
      ),
    createAssistant: (document) =>
      call(
        { method: "POST", path: "/v1/assistants", body: document },
        (body) => body as Assistant,
      ),
    replaceAssistant: (assistantID, document, ifUpdatedAt) =>
      call(
        {
          method: "PUT",
          path: replacePath(assistantID, ifUpdatedAt),
          body: document,
        },
        (body) => body as Assistant,
      ),
    setPublicAccess: (assistantID, publicAccess, ifUpdatedAt) =>
      call(
        {
          method: "PUT",
          path: publicAccessPath(assistantID, ifUpdatedAt),
          body: { publicAccess },
        },
        (body) => body as Assistant,
      ),
    checkAssistant: (document) =>
      call(
        { method: "POST", path: "/v1/assistants/check", body: document },
        nothing,
        false,
      ),
    listFiles: (assistantID) =>
      call(
        { method: "GET", path: knowledgeBasePath(assistantID) },
        (body) => body as KnowledgeBase,
      ),
    uploadFile: (assistantID, fileID, upload) =>
      call(
        { method: "PUT", path: filePath(assistantID, fileID), body: upload },
        (body) => body as KnowledgeFile,
      ),
    deleteFile: (assistantID, fileID) =>
      call(
        { method: "DELETE", path: filePath(assistantID, fileID) },
        nothing,
        false,
      ),
    listAPIKeys: () =>
      call(
        { method: "GET", path: "/v1/api-keys" },
        (body) => (body as { apiKeys: APIKey[] }).apiKeys,
      ),
    requestAPIKey: (request) =>
      call(
        { method: "POST", path: "/v1/api-keys", body: request },
        (body) => body as RequestedAPIKey,
      ),
    revokeAPIKey: (keyID) =>
      call(
        {
          method: "DELETE",
          path: `/v1/api-keys/${encodeURIComponent(keyID)}`,
        },
        nothing,
        false,
      ),
    readUsage: () =>
      call({ method: "GET", path: "/v1/usage" }, (body) => body as Usage),
    readUsageReport: (period) =>
      call(
        {
          method: "GET",
          path: `/v1/usage/report?${new URLSearchParams({ ...period }).toString()}`,
        },
        (body) => body as UsageReport,
      ),
    readOrganization: () =>
      call(
        { method: "GET", path: "/v1/organization" },
        (body) => body as WispOrganization,
      ),
    listApprovedMembers: () =>
      call(
        { method: "GET", path: "/v1/approved-members" },
        (body) => (body as { memberUserIDs: string[] }).memberUserIDs,
      ),
    listPasskeys: () =>
      call(
        { method: "GET", path: "/v1/passkeys" },
        (body) => (body as { passkeys: Passkey[] }).passkeys,
      ),
    mintCopilotSessionToken: () =>
      call(
        { method: "POST", path: copilotSessionTokenPath, body: {} },
        (body) => sessionTokenSchema.parse(body),
      ),
    ...usageGroupsAPI(call),
    ...installationsAPI(call),
    ...houseStyleAPI(call),
  };
}
