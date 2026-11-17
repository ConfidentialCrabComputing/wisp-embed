import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startService } from "../../src/service.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { databaseURL, postTurn, serviceConfig, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });

let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function itemPath(assistantID: string): string {
  return `/v1/assistants/${assistantID}`;
}

function statusForDeclaredLength(path: string, bytes: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const headers = { authorization: `Bearer ${stack.key}`, "content-type": "application/json", "content-length": String(bytes) };
    const request = httpRequest(`${stack.service.url}${path}`, { method: "POST", headers }, (response) => {
      resolve(response.statusCode ?? 0);
      request.destroy();
    });
    request.on("error", reject);
    request.flushHeaders();
  });
}

function systemPrompts(): string[] {
  return stack.fake.requests
    .filter((request) => request.path === "/v1/chat/completions")
    .map((request) => (JSON.parse(request.body) as { messages: { content: string }[] }).messages[0]?.content ?? "");
}

describe("Assistant documents", () => {
  it("creates, reads, lists, replaces and deletes an Assistant as a whole document", async () => {
    const created = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    expect(created).toEqual({
      assistantID: expect.stringMatching(/^[0-9a-f-]{36}$/),
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      document: { ...testDocument({ name: "dashboard-prod" }), limits: { tokensPerEndUserPerDay: 100_000, concurrentTurnsPerEndUser: 2, imageBytes: 2_097_152, imagesPerMessage: 5 } },
      modelWithdrawal: null,
    });
    expect(await call(stack.service.url, "GET", itemPath(created.assistantID), { key: stack.key })).toMatchObject({ status: 200, body: created });
    const listed = await call<{ assistants: TestAssistant[] }>(stack.service.url, "GET", "/v1/assistants", { key: stack.key });
    expect(listed.body.assistants.map((assistant) => assistant.assistantID)).toEqual([stack.assistant.assistantID, created.assistantID]);
    const limits = { tokensPerEndUserPerDay: 10, concurrentTurnsPerEndUser: 1, imageBytes: 1024, imagesPerMessage: 1 };
    const replaced = await call<TestAssistant>(stack.service.url, "PUT", itemPath(created.assistantID), { key: stack.key, body: testDocument({ limits, dictation: true }) });
    expect(replaced).toMatchObject({ status: 200, body: { assistantID: created.assistantID, createdAt: created.createdAt, document: { limits, dictation: true } } });
    const withoutImageLimits = testDocument({ limits: { tokensPerEndUserPerDay: 10, concurrentTurnsPerEndUser: 1 } });
    const reset = await call<TestAssistant>(stack.service.url, "PUT", itemPath(created.assistantID), { key: stack.key, body: withoutImageLimits });
    expect(reset.body.document.limits).toEqual({ tokensPerEndUserPerDay: 10, concurrentTurnsPerEndUser: 1, imageBytes: 2_097_152, imagesPerMessage: 5 });
    expect((await call(stack.service.url, "DELETE", itemPath(created.assistantID), { key: stack.key })).status).toBe(204);
    expect(await call(stack.service.url, "GET", itemPath(created.assistantID), { key: stack.key })).toMatchObject({ status: 404, body: { error: "assistantNotFound" } });
    expect((await call(stack.service.url, "DELETE", itemPath(created.assistantID), { key: stack.key })).status).toBe(404);
  });

  it("validates the complete document on create and on replace, and changes nothing when it is refused", async () => {
    const invalid = await call<{ error: string; issues: { path: string; message: string }[] }>(stack.service.url, "POST", "/v1/assistants", {
      key: stack.key,
      body: testDocument({ retentionMinutes: 5, model: "unlisted" }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.issues.map((issue) => issue.path)).toEqual(["retentionMinutes", "model"]);
    const wrongModel = await call<{ issues: { path: string }[] }>(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ model: "unlisted" }) });
    expect(wrongModel.body.issues).toEqual([{ path: "model", message: "The model is not in the catalogue" }]);
    const partial = await call(stack.service.url, "PUT", itemPath(stack.assistant.assistantID), { key: stack.key, body: { name: "only a name" } });
    expect(partial.status).toBe(400);
    expect((await call(stack.service.url, "PUT", itemPath(stack.assistant.assistantID), { key: stack.key, rawBody: "not json" })).status).toBe(400);
    expect(await statusForDeclaredLength("/v1/assistants", 256 * 1024 + 1)).toBe(413);
    expect((await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ name: "a\u0000b" }) })).status).toBe(400);
    const unchanged = await call<TestAssistant>(stack.service.url, "GET", itemPath(stack.assistant.assistantID), { key: stack.key });
    expect(unchanged.body).toEqual(stack.assistant);
  });

  it("accepts a 32 KB template even when the client escapes every character", async () => {
    const template = "é".repeat(16 * 1024);
    const escaped = JSON.stringify(testDocument({ prompt: { template, variables: [] } })).replace(/é/g, "\\u00e9");
    expect(escaped.length).toBeGreaterThan(64 * 1024);
    const created = await call<TestAssistant>(stack.service.url, "POST", "/v1/assistants", { key: stack.key, rawBody: escaped });
    expect(created.status).toBe(201);
    expect(created.body.document.prompt).toEqual({ template, variables: [] });
  });

  it("keeps Organizations apart: another Organization's key cannot list, read, replace or delete an Assistant", async () => {
    const other = await createTestOrganization(stack.service.url, "Other");
    const key = other.bootstrapKey.key;
    const target = itemPath(stack.assistant.assistantID);
    const unknown = itemPath(randomUUID());
    const listed = await call<{ assistants: TestAssistant[] }>(stack.service.url, "GET", "/v1/assistants", { key });
    expect(listed.body.assistants).toEqual([]);
    for (const [method, body] of [["GET", undefined], ["PUT", testDocument({ name: "taken over" })], ["DELETE", undefined]] as const) {
      const foreign = await call(stack.service.url, method, target, { key, body });
      const missing = await call(stack.service.url, method, unknown, { key, body });
      expect([foreign.status, foreign.body], method).toEqual([404, { error: "assistantNotFound" }]);
      expect([missing.status, missing.body], method).toEqual([foreign.status, foreign.body]);
    }
    const { rows } = await database.query<{ organization_id: string; name: string }>("SELECT organization_id, document->>'name' AS name FROM assistants WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(rows).toEqual([{ organization_id: stack.organization.organizationID, name: "dashboard-staging" }]);
  });

  it("refuses a scoped key outside its scope exactly as for an unknown Assistant, and serves it inside", async () => {
    const outside = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    const { key } = await createTestKey(stack.service.url, stack.key, { name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    const listed = await call<{ assistants: TestAssistant[] }>(stack.service.url, "GET", "/v1/assistants", { key });
    expect(listed.body.assistants.map((assistant) => assistant.assistantID)).toEqual([stack.assistant.assistantID]);
    for (const [method, body] of [["GET", undefined], ["PUT", testDocument()], ["DELETE", undefined]] as const) {
      const refused = await call(stack.service.url, method, itemPath(outside.assistantID), { key, body });
      expect([refused.status, refused.body], method).toEqual([404, { error: "assistantNotFound" }]);
    }
    expect((await call(stack.service.url, "GET", itemPath(stack.assistant.assistantID), { key })).status).toBe(200);
    expect((await call(stack.service.url, "PUT", itemPath(stack.assistant.assistantID), { key, body: testDocument({ dictation: true }) })).status).toBe(200);
    expect((await call(stack.service.url, "DELETE", itemPath(stack.assistant.assistantID), { key })).status).toBe(204);
    expect((await call(stack.service.url, "GET", itemPath(outside.assistantID), { key: stack.key })).status).toBe(200);
  });

  it("answers a malformed Assistant id like an unknown one", async () => {
    for (const assistantID of ["not-a-uuid", "1", "%27%20OR%201%3D1"]) {
      const response = await call(stack.service.url, "GET", itemPath(assistantID), { key: stack.key });
      expect([response.status, response.body], assistantID).toEqual([404, { error: "assistantNotFound" }]);
    }
  });
});

describe("Turns use the current Assistant document", () => {
  it("sends a replaced prompt on the next Turn of an existing SDK conversation", async () => {
    expect(await stack.conversation.sendMessage("first")).toEqual({ status: "completed" });
    const prompt = { template: "You now answer as {{role}} for {{plan}}.", variables: ["role", "plan"] };
    expect((await call(stack.service.url, "PUT", itemPath(stack.assistant.assistantID), { key: stack.key, body: testDocument({ prompt }) })).status).toBe(200);
    expect(await stack.conversation.sendMessage("second")).toEqual({ status: "completed" });
    expect(systemPrompts()).toEqual(["You help the user of the {{plan}} plan.", "You now answer as {{role}} for {{plan}}."]);
  });

  it("answers the next Turn of a deleted Assistant with 404", async () => {
    expect((await call(stack.service.url, "DELETE", itemPath(stack.assistant.assistantID), { key: stack.key })).status).toBe(204);
    expect(await stack.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "requestRejected", httpStatus: 404 });
  });

  it("serves no Turn at all unless unauthenticated Turns are explicitly allowed", async () => {
    const locked = await startService(serviceConfig(stack.fake, { allowUnauthenticatedTurns: false }), () => undefined);
    try {
      const response = await postTurn(locked.url, stack.assistant.assistantID, JSON.stringify({ message: { text: "Hi" } }));
      expect([response.status, await response.json()]).toEqual([404, { error: "routeNotFound" }]);
      expect(stack.fake.requests).toEqual([]);
    } finally {
      await locked.close();
    }
  });
});
