import { describe, expect, it } from "vitest";
import { createManagementAPI } from "../src/managementAPI.js";
import {
  apiKey,
  assistant,
  document,
  fakeClient,
  json,
  knowledgeFile,
  models,
} from "./fixtures.js";

describe("the management API", () => {
  it("sends each operation as one request and reads its body", async () => {
    const client = fakeClient((request) => {
      if (request.path === "/v1/models") {
        return json(200, { models });
      }
      if (request.method === "GET" && request.path === "/v1/assistants") {
        return json(200, { assistants: [assistant()] });
      }
      if (request.method === "POST") {
        return json(201, assistant());
      }
      return json(200, assistant());
    });
    const api = createManagementAPI(client);
    expect(await api.listModels()).toEqual({ kind: "ok", value: models });
    expect(await api.listAssistants()).toEqual({
      kind: "ok",
      value: [assistant()],
    });
    expect(await api.readAssistant("a/1")).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(await api.createAssistant(document)).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(await api.replaceAssistant("a1", document)).toEqual({
      kind: "ok",
      value: assistant(),
    });
    expect(
      client.requests.map(({ method, path, body }) => ({ method, path, body })),
    ).toEqual([
      { method: "GET", path: "/v1/models", body: undefined },
      { method: "GET", path: "/v1/assistants", body: undefined },
      { method: "GET", path: "/v1/assistants/a%2F1", body: undefined },
      { method: "POST", path: "/v1/assistants", body: document },
      { method: "PUT", path: "/v1/assistants/a1", body: document },
    ]);
  });

  it("treats a rejected request, a lost answer, a broken stream and an unreadable success as unknown", async () => {
    for (const failure of [
      "requestRejected",
      "responseLost",
      "streamBroken",
    ] as const) {
      expect(
        await createManagementAPI(
          fakeClient(() => ({ failure })),
        ).createAssistant(document),
      ).toEqual({ kind: "unknown" });
    }
    expect(
      await createManagementAPI(
        fakeClient(() => new Response("{", { status: 201 })),
      ).createAssistant(document),
    ).toEqual({ kind: "unknown" });
  });

  it("reports definite failures as refusals", async () => {
    expect(
      await createManagementAPI(
        fakeClient(() => ({ failure: "attestationFailed" })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 0, error: "attestationFailed" });
    expect(
      await createManagementAPI(
        fakeClient(() => json(401, { error: "unauthenticated" })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 401, error: "unauthenticated" });
    expect(
      await createManagementAPI(
        fakeClient(() => json(500, {})),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 500, error: "failed" });
    expect(
      await createManagementAPI(
        fakeClient(() => new Response("oops", { status: 502 })),
      ).listAssistants(),
    ).toEqual({ kind: "refused", status: 502, error: "unreadableResponse" });
    const throwing = fakeClient(() => Promise.reject(new Error("no token")));
    expect(await createManagementAPI(throwing).listAssistants()).toEqual({
      kind: "refused",
      status: 0,
      error: "credentialUnavailable",
    });
  });

  it("returns validation issues", async () => {
    const issues = [{ path: "clientTools.0.parameters", message: "bad" }];
    expect(
      await createManagementAPI(
        fakeClient(() => json(400, { error: "invalidRequest", issues })),
      ).createAssistant(document),
    ).toEqual({ kind: "invalid", issues });
    expect(
      await createManagementAPI(
        fakeClient(() => json(400, { error: "payloadTooLarge" })),
      ).createAssistant(document),
    ).toEqual({ kind: "refused", status: 400, error: "payloadTooLarge" });
  });

  it("treats a request aborted by closing the channel as unknown", async () => {
    const aborted = fakeClient(() => Promise.reject(new DOMException("The channel was closed.", "AbortError")));
    expect(await createManagementAPI(aborted).listAssistants()).toEqual({ kind: "unknown" });
  });

  it("sends the Knowledge Base, API key and usage operations to their routes", async () => {
    const usage = {
      month: "2026-11",
      organization: { monthlyTokenLimit: 10, usedTokens: 4, remainingTokens: 5 },
      assistants: [],
    };
    const report = {
      from: "2026-11-01",
      to: "2026-11-30",
      granularity: "week",
      organization: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, dictatedSeconds: 0, records: 0, estimatedRecords: 0, unpricedRecords: 0, costUSD: 0 },
      rows: [],
    };
    const upload = { name: "a.md", mediaType: "text/markdown", content: "# A" };
    const client = fakeClient((request) => {
      if (request.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (request.path === "/v1/api-keys") {
        return json(200, { apiKeys: [apiKey()] });
      }
      if (request.path === "/v1/usage") {
        return json(200, usage);
      }
      if (request.path.startsWith("/v1/usage/report?")) {
        return json(200, report);
      }
      if (request.method === "PUT") {
        return json(202, knowledgeFile({ state: "indexing" }));
      }
      return json(200, { revision: 2, files: [knowledgeFile()] });
    });
    const api = createManagementAPI(client);
    expect(await api.listFiles("a/1")).toEqual({
      kind: "ok",
      value: { revision: 2, files: [knowledgeFile()] },
    });
    expect(await api.uploadFile("a1", "f/1", upload)).toEqual({
      kind: "ok",
      value: knowledgeFile({ state: "indexing" }),
    });
    expect(await api.deleteFile("a1", "f1")).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(await api.listAPIKeys()).toEqual({ kind: "ok", value: [apiKey()] });
    expect(await api.revokeAPIKey("k/1")).toEqual({
      kind: "ok",
      value: undefined,
    });
    expect(await api.readUsage()).toEqual({ kind: "ok", value: usage });
    expect(await api.readUsageReport({ from: "2026-11-01", to: "2026-11-30", granularity: "week" })).toEqual({ kind: "ok", value: report });
    expect(
      client.requests.map(({ method, path, body }) => ({ method, path, body })),
    ).toEqual([
      { method: "GET", path: "/v1/assistants/a%2F1/knowledge-base", body: undefined },
      { method: "PUT", path: "/v1/assistants/a1/knowledge-base/files/f%2F1", body: upload },
      { method: "DELETE", path: "/v1/assistants/a1/knowledge-base/files/f1", body: undefined },
      { method: "GET", path: "/v1/api-keys", body: undefined },
      { method: "DELETE", path: "/v1/api-keys/k%2F1", body: undefined },
      { method: "GET", path: "/v1/usage", body: undefined },
      { method: "GET", path: "/v1/usage/report?from=2026-11-01&to=2026-11-30&granularity=week", body: undefined },
    ]);
  });

  it("reads a 204 without a body as success, and keeps refusals of deletions", async () => {
    const empty = fakeClient(() => new Response(null, { status: 204 }));
    expect(await createManagementAPI(empty).deleteFile("a1", "f1")).toEqual({ kind: "ok", value: undefined });
    expect(await createManagementAPI(empty).revokeAPIKey("k1")).toEqual({ kind: "ok", value: undefined });
    expect(await createManagementAPI(empty).deleteAssistant("a1")).toEqual({ kind: "ok", value: undefined });
    expect(empty.requests.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/assistants/a1" });
    expect(
      await createManagementAPI(fakeClient(() => json(404, { error: "knowledgeFileNotFound" }))).deleteFile("a1", "f1"),
    ).toEqual({ kind: "refused", status: 404, error: "knowledgeFileNotFound" });
    expect(
      await createManagementAPI(fakeClient(() => json(409, { error: "lastFullAccessKey" }))).revokeAPIKey("k1"),
    ).toEqual({ kind: "refused", status: 409, error: "lastFullAccessKey" });
    expect(
      await createManagementAPI(fakeClient(() => ({ failure: "responseLost" }))).revokeAPIKey("k1"),
    ).toEqual({ kind: "unknown" });
    const api = createManagementAPI(empty);
    expect(await api.listAPIKeys()).toEqual({ kind: "unknown" });
    expect(await api.listFiles("a1")).toEqual({ kind: "unknown" });
    expect(await api.readUsage()).toEqual({ kind: "unknown" });
  });
});
