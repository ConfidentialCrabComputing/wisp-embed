import { randomUUID } from "node:crypto";
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, operatorToken } from "../helpers/api.js";
import type { CreatedOrganization } from "../helpers/api.js";
import { routeInventory } from "../helpers/routes.js";
import { serviceConfig, startStack, startTestService } from "../helpers/stack.js";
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
  it("creates an Organization with its monthly token limit and enrollment public key, and returns no secret", async () => {
    const pair = generateEnrollmentKeyPair();
    const created = await call<CreatedOrganization>(stack.service.url, "POST", organizationsPath, {
      operator: operatorToken,
      body: { name: "Acme", monthlyTokenLimit: 5_000_000, enrollmentPublicKey: pair.publicKey },
    });
    expect(created).toMatchObject({ status: 201 });
    expect(created.body).toStrictEqual({ organizationID: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "Acme", monthlyTokenLimit: 5_000_000, createdAt: expect.any(String) });
    expect(JSON.stringify(created.body)).not.toMatch(/wek_|key/i);
    const enrolled = await enroll({ serviceURL: stack.service.url, organizationID: created.body.organizationID, privateKey: pair.privateKey, verification: "off" });
    const listed = await call(stack.service.url, "GET", "/v1/assistants", { key: enrolled.apiKey.key });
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
    const body = { name: "Intruder", monthlyTokenLimit: 1, enrollmentPublicKey: generateEnrollmentKeyPair().publicKey };
    const attempts = [
      await call(stack.service.url, "POST", organizationsPath, { body }),
      await call(stack.service.url, "POST", organizationsPath, { operator: `${operatorToken}x`, body }),
      await call(stack.service.url, "POST", organizationsPath, { operator: "", body }),
      await call(stack.service.url, "POST", organizationsPath, { key: stack.key, body }),
      await call(stack.service.url, "PUT", limitPath(stack.organization.organizationID), { key: stack.key, body: { monthlyTokenLimit: 1 } }),
    ];
    expect(attempts.map((attempt) => [attempt.status, attempt.body])).toEqual(attempts.map(() => [401, { error: "unauthenticated" }]));
  });

  it("keeps sign-up gated: only the operator creates an approved Organization, a request creates a pending one, and no operator token disables the operator route", async () => {
    const routes = await routeInventory();
    expect([...new Set(routes)]).toEqual([
      "GET /v1/operator/organizations",
      "POST /v1/operator/organizations",
      "PUT /v1/operator/organizations/:organizationID/monthly-token-limit",
      "POST /v1/operator/organizations/:organizationID/approval",
      "DELETE /v1/operator/organizations/:organizationID/request",
      "POST /v1/assistants",
      "POST /v1/assistants/check",
      "GET /v1/assistants",
      "GET /v1/assistants/:assistantID",
      "PUT /v1/assistants/:assistantID",
      "PUT /v1/assistants/:assistantID/public-access",
      "DELETE /v1/assistants/:assistantID",
      "POST /v1/api-keys",
      "GET /v1/api-keys",
      "DELETE /v1/api-keys/:keyID",
      "POST /v1/enrollments",
      "POST /v1/pending-api-keys/read",
      "POST /v1/pending-api-keys/decision",
      "POST /v1/enrollment-key-rotations",
      "POST /v1/organization-requests",
      "POST /v1/console-links",
      "POST /v1/member-decisions",
      "GET /v1/passkeys",
      "POST /v1/passkeys",
      "POST /v1/passkey-removals",
      "POST /v1/passkeys/read",
      "GET /v1/self-service",
      "POST /v1/self-service/activations",
      "POST /v1/key-takeovers",
      "POST /v1/limit-requests",
      "GET /v1/models",
      "POST /v1/assistants/:assistantID/session-tokens",
      "POST /v1/assistants/:assistantID/browser-session-tokens",
      "POST /v1/back-office-keys",
      "GET /v1/back-office-keys",
      "DELETE /v1/back-office-keys/:keyID",
      "POST /v1/assistants/:assistantID/back-office-session-tokens",
      "GET /v1/house-style",
      "PUT /v1/house-style",
      "POST /v1/copilot/session-tokens",
      "GET /v1/assistants/:assistantID/conversations",
      "GET /v1/assistants/:assistantID/conversations/:conversationID",
      "DELETE /v1/assistants/:assistantID/conversations/:conversationID",
      "POST /v1/assistants/:assistantID/conversations/:conversationID/contextual-updates",
      "GET /v1/assistants/:assistantID/conversations/:conversationID/images/:sequence/:position",
      "POST /v1/assistants/:assistantID/end-user-conversations/search",
      "POST /v1/assistants/:assistantID/end-user-conversations/delete",
      "POST /v1/assistants/:assistantID/conversations/:conversationID/turns",
      "POST /v1/assistants/:assistantID/conversations/:conversationID/turns/cancel",
      "GET /v1/assistants/:assistantID/capabilities",
      "PUT /v1/assistants/:assistantID/conversations/:conversationID/documents/:documentID",
      "DELETE /v1/assistants/:assistantID/conversations/:conversationID/documents/:documentID",
      "GET /v1/usage",
      "GET /v1/usage/report",
      "POST /v1/usage/end-users",
      "GET /v1/operator/usage",
      "GET /v1/usage-groups/policy",
      "PUT /v1/usage-groups/policy",
      "POST /v1/usage-groups/read",
      "PUT /v1/usage-groups/limit",
      "POST /v1/usage-groups/report",
      "GET /v1/organization",
      "GET /v1/approved-members",
      "PUT /v1/assistants/:assistantID/knowledge-base/files/:fileID",
      "GET /v1/assistants/:assistantID/knowledge-base",
      "DELETE /v1/assistants/:assistantID/knowledge-base/files/:fileID",
      "POST /v1/assistants/:assistantID/dictations",
      "PUT /v1/assistants/:assistantID/realtime-dictations/:dictationID",
      "DELETE /v1/assistants/:assistantID/realtime-dictations/:dictationID",
      "PUT /v1/assistants/:assistantID/realtime-dictations/:dictationID/acceptances/:acceptanceID/chunks/:index",
      "PUT /v1/assistants/:assistantID/realtime-dictations/:dictationID/acceptances/:acceptanceID/stop",
      "GET /v1/assistants/:assistantID/realtime-dictations/:dictationID/acceptances/:acceptanceID/events",
    ]);
    const closed = await startTestService(serviceConfig(stack.fake, { operatorToken: undefined }), () => undefined);
    try {
      const response = await call(closed.url, "POST", organizationsPath, { operator: operatorToken, body: { name: "Self", monthlyTokenLimit: 1, enrollmentPublicKey: generateEnrollmentKeyPair().publicKey } });
      expect(response).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    } finally {
      await closed.close();
    }
  });

  it("validates the Organization before creating it", async () => {
    const enrollmentPublicKey = generateEnrollmentKeyPair().publicKey;
    const invalid = [
      { name: "", monthlyTokenLimit: 1, enrollmentPublicKey },
      { name: "x".repeat(101), monthlyTokenLimit: 1, enrollmentPublicKey },
      { name: "a\u0000b", monthlyTokenLimit: 1, enrollmentPublicKey },
      { name: "Valid", enrollmentPublicKey },
      { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey, extra: true },
      { name: "Valid", monthlyTokenLimit: 1 },
      { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey: Buffer.alloc(33).toString("base64url") },
      { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey: Buffer.alloc(32).toString("base64url") },
      { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey: Buffer.alloc(32, 255).toString("base64url") },
      { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey: Buffer.from("01".padEnd(64, "0"), "hex").toString("base64url") },
    ];
    for (const body of invalid) {
      const response = await call(stack.service.url, "POST", organizationsPath, { operator: operatorToken, body });
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
    expect((await call(stack.service.url, "POST", organizationsPath, { operator: operatorToken, rawBody: "{" })).status).toBe(400);
    const shortKey = await call(stack.service.url, "POST", organizationsPath, { operator: operatorToken, body: { name: "Valid", monthlyTokenLimit: 1, enrollmentPublicKey: Buffer.alloc(31).toString("base64url") } });
    expect(shortKey).toMatchObject({ status: 400, body: { error: "invalidRequest", issues: [{ path: "enrollmentPublicKey" }] } });
  });
});
