import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, testDocument } from "../helpers/api.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
let stack: Stack;

beforeAll(async () => {
  stack = await startStack();
});

afterAll(async () => {
  await database.end();
  await stack.close();
});

interface Stored {
  assistantID: string;
  updatedAt: string;
  document: { name: string };
}

function replace(assistantID: string, name: string, ifUpdatedAt?: string, key = stack.key) {
  let path = `/v1/assistants/${assistantID}`;
  if (ifUpdatedAt !== undefined) {
    path = `${path}?${new URLSearchParams({ ifUpdatedAt }).toString()}`;
  }
  return call<Stored>(stack.service.url, "PUT", path, { key, body: testDocument({ name }) });
}

describe("a conditional replace of an Assistant", () => {
  it("writes only over the version its writer read, and says when another save came first", async () => {
    const created = (await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "First" }))) as unknown as Stored;
    const first = await replace(created.assistantID, "Second", created.updatedAt);
    expect([first.status, first.body.document.name]).toEqual([200, "Second"]);
    const late = await replace(created.assistantID, "Late", created.updatedAt);
    expect([late.status, late.body]).toEqual([409, { error: "assistantChanged" }]);
    const read = await call<Stored>(stack.service.url, "GET", `/v1/assistants/${created.assistantID}`, { key: stack.key });
    expect(read.body.document.name).toBe("Second");
    expect((await replace(created.assistantID, "Third", first.body.updatedAt)).status).toBe(200);
    expect((await replace(created.assistantID, "Unconditional")).status).toBe(200);
  });

  it("gives each write a later updatedAt, even when the clock has not moved past the last one", async () => {
    const created = (await createTestAssistant(stack.service.url, stack.key, testDocument())) as unknown as Stored;
    const ahead = "2999-01-01T00:00:00.000Z";
    await database.query("UPDATE assistants SET updated_at = $2 WHERE assistant_id = $1", [created.assistantID, ahead]);
    const first = await replace(created.assistantID, "Ahead one", ahead);
    expect([first.status, first.body.updatedAt]).toEqual([200, "2999-01-01T00:00:00.001Z"]);
    const stale = await replace(created.assistantID, "Stale", ahead);
    expect(stale.status).toBe(409);
  });

  it("lets exactly one of two saves made at once over the same version through", async () => {
    const created = (await createTestAssistant(stack.service.url, stack.key, testDocument({ name: "Shared" }))) as unknown as Stored;
    const saves = await Promise.all(["Left", "Right"].map((name) => replace(created.assistantID, name, created.updatedAt)));
    expect(saves.map((save) => save.status).sort()).toEqual([200, 409]);
    const winner = saves.find((save) => save.status === 200);
    const read = await call<Stored>(stack.service.url, "GET", `/v1/assistants/${created.assistantID}`, { key: stack.key });
    expect(read.body.document.name).toBe(winner?.body.document.name);
  });

  it("answers 404, not 409, to a key that does not reach the Assistant, so a conflict reveals nothing", async () => {
    const reached = (await createTestAssistant(stack.service.url, stack.key, testDocument())) as unknown as Stored;
    const hidden = (await createTestAssistant(stack.service.url, stack.key, testDocument())) as unknown as Stored;
    const scoped = await createTestKey(stack.service.url, stack.key, { name: "scoped", assistantIDs: [reached.assistantID] });
    const stale = "2000-01-01T00:00:00.000Z";
    const answer = await replace(hidden.assistantID, "Out of scope", stale, scoped.key);
    expect([answer.status, answer.body]).toEqual([404, { error: "assistantNotFound" }]);
    expect((await replace(reached.assistantID, "In scope", stale, scoped.key)).status).toBe(409);
  });

  it("answers 404 for an unknown Assistant and 400 for an unreadable condition", async () => {
    const missing = await replace(randomUUID(), "Nobody", new Date().toISOString());
    expect([missing.status, missing.body]).toEqual([404, { error: "assistantNotFound" }]);
    const created = (await createTestAssistant(stack.service.url, stack.key, testDocument())) as unknown as Stored;
    const unreadable = await replace(created.assistantID, "x", "yesterday");
    expect(unreadable.status).toBe(400);
  });
});

describe("the Assistant document check", () => {
  it("answers 204 for a document the service would save and its issues otherwise, and saves nothing", async () => {
    const before = await call<{ assistants: unknown[] }>(stack.service.url, "GET", "/v1/assistants", { key: stack.key });
    const valid = await call(stack.service.url, "POST", "/v1/assistants/check", { key: stack.key, body: testDocument() });
    expect(valid.status).toBe(204);
    const lookahead = testDocument({
      clientTools: [{ name: "findOrder", description: "Finds an order", parameters: { type: "object", properties: { code: { type: "string", pattern: "^(?!test).*$" } } } }],
    });
    const refused = await call<{ error: string; issues: { path: string }[] }>(stack.service.url, "POST", "/v1/assistants/check", { key: stack.key, body: lookahead });
    expect([refused.status, refused.body.error, refused.body.issues.map((issue) => issue.path)]).toEqual([400, "invalidRequest", ["clientTools.0.parameters"]]);
    const after = await call<{ assistants: unknown[] }>(stack.service.url, "GET", "/v1/assistants", { key: stack.key });
    expect(after.body.assistants.length).toBe(before.body.assistants.length);
  });
});
