import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { loadCatalogue } from "../../src/catalogue.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, operatorToken } from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { fixtureCataloguePath, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const organizationsPath = "/v1/operator/organizations";

let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

function limitPath(organizationID: string): string {
  return `${organizationsPath}/${organizationID}/monthly-token-limit`;
}

describe("the operator path", () => {
  it("creates an Organization with its monthly token limit and one show-once bootstrap key", async () => {
    const created = await call<TestOrganization>(stack.service.url, "POST", organizationsPath, { operator: operatorToken, body: { name: "Inflow", monthlyTokenLimit: 5_000_000 } });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      organizationID: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "Inflow",
      monthlyTokenLimit: 5_000_000,
      createdAt: expect.any(String),
      bootstrapKey: {
        keyID: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/),
        name: "bootstrap",
        assistantIDs: null,
        createdAt: expect.any(String),
        lastUsedAt: null,
        key: expect.stringMatching(/^wek_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{43}$/),
      },
    });
    expect(created.body.bootstrapKey.key).toContain(created.body.bootstrapKey.keyID);
    const listed = await call(stack.service.url, "GET", "/v1/assistants", { key: created.body.bootstrapKey.key });
    expect(listed).toMatchObject({ status: 200, body: { assistants: [] } });
  });

  it("sets and changes the monthly token limit", async () => {
    const { organizationID } = stack.organization;
    expect(await call(stack.service.url, "PUT", limitPath(organizationID), { operator: operatorToken, body: { monthlyTokenLimit: 42 } })).toMatchObject({
      status: 200,
      body: { organizationID, name: "Example", monthlyTokenLimit: 42 },
    });
    expect(await call(stack.service.url, "PUT", limitPath(organizationID), { operator: operatorToken, body: { monthlyTokenLimit: 0 } })).toMatchObject({
      status: 200,
      body: { monthlyTokenLimit: 0 },
    });
    for (const monthlyTokenLimit of [-1, 1.5, 2 ** 53, "100"]) {
      const response = await call(stack.service.url, "PUT", limitPath(organizationID), { operator: operatorToken, body: { monthlyTokenLimit } });
      expect(response.status, String(monthlyTokenLimit)).toBe(400);
    }
    for (const unknownID of [randomUUID(), "not-a-uuid"]) {
      const response = await call(stack.service.url, "PUT", limitPath(unknownID), { operator: operatorToken, body: { monthlyTokenLimit: 1 } });
      expect(response).toMatchObject({ status: 404, body: { error: "organizationNotFound" } });
    }
  });

  it("refuses every operator request without the operator token", async () => {
    const body = { name: "Intruder", monthlyTokenLimit: 1 };
    const attempts = [
      await call(stack.service.url, "POST", organizationsPath, { body }),
      await call(stack.service.url, "POST", organizationsPath, { operator: `${operatorToken}x`, body }),
      await call(stack.service.url, "POST", organizationsPath, { operator: "", body }),
      await call(stack.service.url, "POST", organizationsPath, { key: stack.key, body }),
      await call(stack.service.url, "PUT", limitPath(stack.organization.organizationID), { key: stack.key, body: { monthlyTokenLimit: 1 } }),
    ];
    expect(attempts.map((attempt) => [attempt.status, attempt.body])).toEqual(attempts.map(() => [401, { error: "unauthenticated" }]));
  });

  it("keeps sign-up closed: the only route that creates an Organization is the operator's, and no operator token disables it", async () => {
    const pool = new pg.Pool();
    const proxy = { proxyURL: "http://127.0.0.1:1", stallTimeoutMs: 1, bearer: async () => "", assertProxyAttested: () => undefined };
    const app = createApp({ pool, verifierKey: randomBytes(32), operatorToken, sessionTokenKey: randomBytes(32), keyring: createKeyring(randomBytes(32)), catalogue: loadCatalogue(fixtureCataloguePath), proxy, turnMaxMs: 1000, knowledgeIndexer: { enqueue: () => undefined }, knowledgeRetriever: { retrieve: async () => [] }, transcription: { modelID: "m", provider: "p", upstreamModel: "u", timeoutMs: 1000 }, memberAuth: undefined });
    await pool.end();
    const routes = app.routes.filter((route) => route.method !== "ALL").map((route) => `${route.method} ${route.path}`);
    expect([...new Set(routes)]).toEqual([
      "POST /v1/operator/organizations",
      "PUT /v1/operator/organizations/:organizationID/monthly-token-limit",
      "PUT /v1/operator/organizations/:organizationID/clerk-organization",
      "POST /v1/assistants",
      "GET /v1/assistants",
      "GET /v1/assistants/:assistantID",
      "PUT /v1/assistants/:assistantID",
      "DELETE /v1/assistants/:assistantID",
      "POST /v1/api-keys",
      "GET /v1/api-keys",
      "DELETE /v1/api-keys/:keyID",
      "GET /v1/models",
      "POST /v1/assistants/:assistantID/session-tokens",
      "GET /v1/assistants/:assistantID/conversations",
      "GET /v1/assistants/:assistantID/conversations/:conversationID",
      "DELETE /v1/assistants/:assistantID/conversations/:conversationID",
      "POST /v1/assistants/:assistantID/conversations/:conversationID/contextual-updates",
      "GET /v1/assistants/:assistantID/conversations/:conversationID/images/:sequence/:position",
      "POST /v1/assistants/:assistantID/end-user-conversations/search",
      "POST /v1/assistants/:assistantID/end-user-conversations/delete",
      "POST /v1/assistants/:assistantID/conversations/:conversationID/turns",
      "GET /v1/assistants/:assistantID/capabilities",
      "GET /v1/usage",
      "GET /v1/operator/usage",
      "PUT /v1/assistants/:assistantID/knowledge-base/files/:fileID",
      "GET /v1/assistants/:assistantID/knowledge-base",
      "DELETE /v1/assistants/:assistantID/knowledge-base/files/:fileID",
      "POST /v1/assistants/:assistantID/dictations",
    ]);
    const closed = await startTestService(serviceConfig(stack.fake, { operatorToken: undefined }), () => undefined);
    try {
      const response = await call(closed.url, "POST", organizationsPath, { operator: operatorToken, body: { name: "Self", monthlyTokenLimit: 1 } });
      expect(response).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    } finally {
      await closed.close();
    }
  });

  it("validates the Organization before creating it", async () => {
    const invalid = [{ name: "", monthlyTokenLimit: 1 }, { name: "x".repeat(101), monthlyTokenLimit: 1 }, { name: "a\u0000b", monthlyTokenLimit: 1 }, { name: "Valid" }, { name: "Valid", monthlyTokenLimit: 1, extra: true }];
    for (const body of invalid) {
      const response = await call(stack.service.url, "POST", organizationsPath, { operator: operatorToken, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect((await call(stack.service.url, "POST", organizationsPath, { operator: operatorToken, rawBody: "{" })).status).toBe(400);
  });
});
