import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { storedDocumentSchema } from "../../src/assistantDocument.js";
import { assistantDocumentData } from "../../src/recordData.js";
import { createKeyring } from "../../src/rootKey.js";
import { openJSON, StoredDataIntegrityError } from "../../src/sealedBox.js";
import { servicePrompt } from "../../src/servicePrompt.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument } from "../helpers/api.js";
import type { TestAssistant } from "../helpers/api.js";
import { databaseURL, modelRequests, rootKey, startStack } from "../helpers/stack.js";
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

function systemPrompts(): string[] {
  return modelRequests(stack.fake)
    .map((request) => (JSON.parse(request.body) as { messages: { content: string }[] }).messages[0]?.content ?? "");
}

describe("Assistant documents", () => {
  it("creates, reads, lists, replaces and deletes an Assistant as a whole document", async () => {
    const created = await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "dashboard-prod" }));
    expect(created).toEqual({
      assistantID: expect.stringMatching(/^[0-9a-f-]{36}$/),
      knowledgeRevision: 0,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
      document: { ...testDocument({ name: "dashboard-prod" }), access: "endUser", limits: { tokensPerEndUserPerDay: 10_000_000, concurrentTurnsPerEndUser: 2, imageBytes: 2_097_152, imagesPerMessage: 5, documentBytes: 10_485_760, documentsPerMessage: 5 }, clientTools: [], realtimeDictation: false, cancelOnDisconnect: false },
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
    expect(reset.body.document.limits).toEqual({ tokensPerEndUserPerDay: 10, concurrentTurnsPerEndUser: 1, imageBytes: 2_097_152, imagesPerMessage: 5, documentBytes: 10_485_760, documentsPerMessage: 5 });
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
    expect((await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, rawBody: " ".repeat(256 * 1024 + 1) })).status).toBe(413);
    expect((await call(stack.service.url, "POST", "/v1/assistants", { key: stack.key, body: testDocument({ name: "a\u0000b" }) })).status).toBe(400);
    const unchanged = await call<TestAssistant>(stack.service.url, "GET", itemPath(stack.assistant.assistantID), { key: stack.key });
    expect(unchanged.body).toEqual(stack.assistant);
  });

  it("stores an Assistant with realtime dictation off in the form that the release before realtime dictation reads", async () => {
    const { realtimeDictation: _added, ...earlierShape } = storedDocumentSchema.shape;
    const earlierPayload = z.strictObject({ document: z.strictObject(earlierShape), modelWithdrawal: z.unknown() });
    const keyring = createKeyring(rootKey);
    const readEarlier = async (assistantID: string) => {
      const { rows } = await database.query<{ organization_id: string; document: Buffer }>("SELECT organization_id, document FROM assistants WHERE assistant_id = $1", [assistantID]);
      const row = rows[0];
      if (!row) {
        throw new Error("The Assistant has no row");
      }
      return () => openJSON(keyring.organizationKey(row.organization_id), row.document, assistantDocumentData(row.organization_id, assistantID), earlierPayload);
    };
    const off = await createTestAssistant(stack.service.url, stack.key, testDocument({ dictation: true }));
    expect((await readEarlier(off.assistantID))().document).not.toHaveProperty("realtimeDictation");
    expect((await call<TestAssistant>(stack.service.url, "GET", itemPath(off.assistantID), { key: stack.key })).body.document.realtimeDictation).toBe(false);
    const on = await createTestAssistant(stack.service.url, stack.key, testDocument({ dictation: true, realtimeDictation: true }));
    expect(await readEarlier(on.assistantID)).toThrow(StoredDataIntegrityError);
    expect((await call(stack.service.url, "PUT", itemPath(on.assistantID), { key: stack.key, body: testDocument({ dictation: true, realtimeDictation: false }) })).status).toBe(200);
    expect((await readEarlier(on.assistantID))().document).not.toHaveProperty("realtimeDictation");
  });

  it("stores an Assistant that keeps replies after a disconnect in the form that the release before the setting reads", async () => {
    const { cancelOnDisconnect: _added, ...earlierShape } = storedDocumentSchema.shape;
    const earlierPayload = z.strictObject({ document: z.strictObject(earlierShape), modelWithdrawal: z.unknown() });
    const keyring = createKeyring(rootKey);
    const readEarlier = async (assistantID: string) => {
      const { rows } = await database.query<{ organization_id: string; document: Buffer }>("SELECT organization_id, document FROM assistants WHERE assistant_id = $1", [assistantID]);
      const row = rows[0];
      if (!row) {
        throw new Error("The Assistant has no row");
      }
      return () => openJSON(keyring.organizationKey(row.organization_id), row.document, assistantDocumentData(row.organization_id, assistantID), earlierPayload);
    };
    const off = await createTestAssistant(stack.service.url, stack.key, testDocument({}));
    expect((await readEarlier(off.assistantID))().document).not.toHaveProperty("cancelOnDisconnect");
    expect((await call<TestAssistant>(stack.service.url, "GET", itemPath(off.assistantID), { key: stack.key })).body.document.cancelOnDisconnect).toBe(false);
    const on = await createTestAssistant(stack.service.url, stack.key, testDocument({ cancelOnDisconnect: true }));
    expect(await readEarlier(on.assistantID)).toThrow(StoredDataIntegrityError);
    expect((await call<TestAssistant>(stack.service.url, "GET", itemPath(on.assistantID), { key: stack.key })).body.document.cancelOnDisconnect).toBe(true);
  });

  it("stores an Assistant with a backend in the form that the release before access modes reads", async () => {
    const { access: _access, publicAccess: _publicAccess, ...earlierShape } = storedDocumentSchema.shape;
    const earlierPayload = z.strictObject({ document: z.strictObject(earlierShape), modelWithdrawal: z.unknown() });
    const keyring = createKeyring(rootKey);
    const created = await createTestAssistant(stack.service.url, stack.key, testDocument({ access: "endUser" }));
    const { rows } = await database.query<{ organization_id: string; document: Buffer }>("SELECT organization_id, document FROM assistants WHERE assistant_id = $1", [created.assistantID]);
    const row = rows[0];
    if (!row) {
      throw new Error("The Assistant has no row");
    }
    const earlier = openJSON(keyring.organizationKey(row.organization_id), row.document, assistantDocumentData(row.organization_id, created.assistantID), earlierPayload);
    expect([Object.hasOwn(earlier.document, "access"), created.document.access]).toEqual([false, "endUser"]);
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
    const key = other.apiKey.key;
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
    const { rows } = await database.query<{ organization_id: string; updated_at: Date }>("SELECT organization_id, updated_at FROM assistants WHERE assistant_id = $1", [stack.assistant.assistantID]);
    expect(rows).toEqual([{ organization_id: stack.organization.organizationID, updated_at: new Date(stack.assistant.updatedAt) }]);
    expect((await call<TestAssistant>(stack.service.url, "GET", target, { key: stack.key })).body.document.name).toBe("dashboard-staging");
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
    expect(await stack.conversation.sendMessage("first")).toMatchObject({ status: "completed" });
    const prompt = { template: "You now answer as {{role}} for {{plan}}.", variables: ["role", "plan"] };
    expect((await call(stack.service.url, "PUT", itemPath(stack.assistant.assistantID), { key: stack.key, body: testDocument({ prompt }) })).status).toBe(200);
    expect(await stack.conversation.sendMessage("second")).toMatchObject({ status: "completed" });
    expect(systemPrompts()).toEqual([`${servicePrompt}\n\nYou help the user of the {{plan}} plan.`, `${servicePrompt}\n\nYou now answer as {{role}} for {{plan}}.`]);
  });

  it("answers the next Turn of a deleted Assistant with 404, although the conversation's token is still valid", async () => {
    expect(await stack.conversation.sendMessage("first")).toMatchObject({ status: "completed" });
    expect((await call(stack.service.url, "DELETE", itemPath(stack.assistant.assistantID), { key: stack.key })).status).toBe(204);
    expect(await stack.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 404, code: "assistantNotFound" });
  });
});
