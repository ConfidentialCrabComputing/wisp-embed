import type { ServerClient, ServerRequest } from "@usewisp/embed-server/serverClient";
import { sessionTokenFor } from "./quickStartBackend.js";
import type { SignedInUser } from "./quickStartBackend.js";

/*
 * The backend snippets of the guides in docs/organizations, type-checked
 * with this package. Each one calls the API through the encrypted channel
 * of a ServerClient.
 */
export async function call<Answer>(server: ServerClient, request: ServerRequest, ...statuses: number[]): Promise<Answer> {
  const answer = await server.request(request);
  if (!(answer instanceof Response)) {
    throw new Error(`${request.method} ${request.path} failed: ${answer.failure}`);
  }
  if (!statuses.includes(answer.status)) {
    const refusal = (await answer.json().catch(() => ({}))) as { error?: string };
    throw new Error(`${request.method} ${request.path} failed with HTTP ${answer.status} ${refusal.error ?? ""}`);
  }
  if (answer.status === 204) {
    return undefined as Answer;
  }
  return (await answer.json()) as Answer;
}

export async function listAssistants(server: ServerClient): Promise<{ assistantID: string; name: string }[]> {
  const { assistants } = await call<{ assistants: { assistantID: string; document: { name: string } }[] }>(server, { method: "GET", path: "/v1/assistants" }, 200);
  return assistants.map((assistant) => ({ assistantID: assistant.assistantID, name: assistant.document.name }));
}

export interface KnowledgeFile {
  fileID: string;
  name: string;
  state: "indexing" | "indexed" | "failed";
}

export async function uploadKnowledgeFile(server: ServerClient, assistantID: string, name: string, content: string): Promise<KnowledgeFile> {
  const fileID = crypto.randomUUID();
  const body = { name, mediaType: "text/markdown", content };
  return call<KnowledgeFile>(server, { method: "PUT", path: `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`, body }, 202, 200);
}

export async function listKnowledgeFiles(server: ServerClient, assistantID: string): Promise<KnowledgeFile[]> {
  const { files } = await call<{ files: KnowledgeFile[] }>(server, { method: "GET", path: `/v1/assistants/${assistantID}/knowledge-base` }, 200);
  return files;
}

export async function deleteKnowledgeFile(server: ServerClient, assistantID: string, fileID: string): Promise<void> {
  await call(server, { method: "DELETE", path: `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}` }, 204);
}

export interface TokenBudget {
  limit: number;
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number;
  resetsAt: string;
}

export interface Usage {
  month: string;
  organization: { monthlyTokenLimit: number; usedTokens: number; remainingTokens: number };
  assistants: { assistantID: string; inputTokens: number; cachedInputTokens: number; outputTokens: number; dictatedSeconds: number }[];
  assistantBudgets: { assistantID: string; day: TokenBudget | null; month: TokenBudget | null; concurrentTurns: { limit: number; running: number } | null; organizationBindsFirst: boolean }[];
  unavailableAssistantBudgets: string[];
}

export async function readUsage(server: ServerClient): Promise<Usage> {
  return call<Usage>(server, { method: "GET", path: "/v1/usage" }, 200);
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

export interface UsageReport {
  from: string;
  to: string;
  granularity: "hour" | "day" | "week" | "month";
  organization: UsageReportTotals;
  rows: (UsageReportTotals & { bucket: string; assistantID: string; modelID: string })[];
}

export async function readUsageReport(server: ServerClient, from: string, to: string): Promise<UsageReport> {
  const query = new URLSearchParams({ from, to, granularity: "day" });
  return call<UsageReport>(server, { method: "GET", path: `/v1/usage/report?${query}` }, 200);
}

export type EndUserUsageRow = UsageReportTotals & ({ endUserID: string } | { usageGroupID: string }) & { bucket: string; assistantID: string; modelID: string };

export interface EndUserUsageReport {
  from: string;
  to: string;
  granularity: "hour" | "day" | "week" | "month";
  rows: EndUserUsageRow[];
}

export async function readGroupUsage(server: ServerClient, usageGroupIDs: string[], from: string, to: string): Promise<EndUserUsageReport> {
  return call<EndUserUsageReport>(server, { method: "POST", path: "/v1/usage/end-users", body: { from, to, granularity: "month", usageGroupIDs } }, 200);
}

export interface UsageGroupState {
  usageGroupID: string;
  monthlyTokenLimit: number | null;
  limitSource: "group" | "default" | "none";
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number | null;
}

export async function setUsageGroupPolicy(server: ServerClient, defaultMonthlyTokenLimit: number | null, required: boolean): Promise<void> {
  await call(server, { method: "PUT", path: "/v1/usage-groups/policy", body: { defaultMonthlyTokenLimit, required } }, 200);
}

export async function setUsageGroupLimit(server: ServerClient, usageGroupID: string, monthlyTokenLimit: number | null): Promise<UsageGroupState[]> {
  const answer = await call<{ month: string; groups: UsageGroupState[] }>(server, { method: "PUT", path: "/v1/usage-groups/limit", body: { usageGroupID, monthlyTokenLimit } }, 200);
  return answer.groups;
}

export async function readUsageGroups(server: ServerClient, usageGroupIDs: string[]): Promise<UsageGroupState[]> {
  const answer = await call<{ month: string; groups: UsageGroupState[] }>(server, { method: "POST", path: "/v1/usage-groups/read", body: { usageGroupIDs } }, 200);
  return answer.groups;
}

export async function createRestrictedKey(server: ServerClient, name: string, assistantIDs: string[]): Promise<{ keyID: string; key: string }> {
  return call<{ keyID: string; key: string }>(server, { method: "POST", path: "/v1/api-keys", body: { name, assistantIDs } }, 201);
}

export async function eraseEndUser(server: ServerClient, assistantIDs: string[], endUserID: string): Promise<number> {
  let deleted = 0;
  for (const assistantID of assistantIDs) {
    const path = `/v1/assistants/${assistantID}/end-user-conversations/delete`;
    const { deletedCount } = await call<{ deletedCount: number }>(server, { method: "POST", path, body: { endUserID } }, 200);
    deleted += deletedCount;
  }
  return deleted;
}

export async function answerFollowedSessionTokenRequest(server: ServerClient, assistantID: string, endUser: SignedInUser | undefined, request: Request): Promise<Response> {
  if (!endUser) {
    return new Response(null, { status: 401 });
  }
  const expected = request.headers.get("x-expected-end-user-id");
  if (expected !== null && expected !== encodeURIComponent(endUser.userID)) {
    return new Response(null, { status: 409 });
  }
  const token = await sessionTokenFor(server, assistantID, endUser);
  return new Response(JSON.stringify(token), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
}
