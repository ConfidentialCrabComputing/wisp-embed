import { createHash } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { authenticate, recordUse, verifierPurpose } from "../../src/apiKeys.js";
import { deriveKey } from "../../src/rootKey.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, operatorToken, secretOf } from "../helpers/api.js";
import type { CreatedKey } from "../helpers/api.js";
import { databaseURL, rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { serviceFetch } from "../helpers/sealed.js";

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

function createKey(body: Record<string, unknown>): Promise<CreatedKey> {
  return createTestKey(stack.service.url, stack.key, body);
}

function status(key: string): Promise<number> {
  return call(stack.service.url, "GET", "/v1/assistants", { key }).then((response) => response.status);
}

describe("API keys", () => {
  it("returns a key's secret once, and listings carry only its metadata", async () => {
    const created = await createKey({ name: "backend" });
    expect(created).toEqual({
      keyID: expect.any(String),
      name: "backend",
      assistantIDs: null,
      createdByMember: null,
      createdAt: expect.any(String),
      lastUsedAt: null,
      state: "active",
      pendingUntil: null,
      key: expect.stringMatching(/^wek_/),
    });
    const listed = await call<{ apiKeys: Record<string, unknown>[] }>(stack.service.url, "GET", "/v1/api-keys", { key: stack.key });
    const { key: _key, ...metadata } = created;
    const { key: _secret, ...enrolled } = stack.organization.apiKey;
    expect(listed.body.apiKeys).toEqual([{ ...enrolled, createdByMember: null, lastUsedAt: expect.any(String), state: "active", pendingUntil: null }, metadata]);
    const secret = secretOf(created.key);
    const reads = [
      listed,
      await call(stack.service.url, "GET", "/v1/assistants", { key: created.key }),
      await call(stack.service.url, "GET", `/v1/assistants/${stack.assistant.assistantID}`, { key: created.key }),
      await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 7 } }),
    ];
    for (const read of reads) {
      expect(read.status).toBe(200);
      expect(`${JSON.stringify(read.body)} ${JSON.stringify([...read.headers])}`).not.toContain(secret);
    }
  });

  it("stores neither the secret nor a reversible copy of it, only an HMAC verifier", async () => {
    const created = await createKey({ name: "backend" });
    const secret = secretOf(created.key);
    const secretBytes = Buffer.from(secret, "base64url");
    const { rows } = await database.query<Record<string, unknown> & { key_id: string; verifier: Buffer }>("SELECT * FROM api_keys WHERE organization_id = $1", [
      stack.organization.organizationID,
    ]);
    const others = await database.query<Record<string, unknown>>("SELECT o.*, a.document FROM organizations o LEFT JOIN assistants a USING (organization_id) WHERE o.organization_id = $1", [
      stack.organization.organizationID,
    ]);
    const stored = JSON.stringify([rows, others.rows], (_name, value: unknown) => {
      if (value && typeof value === "object" && "type" in value && value.type === "Buffer" && "data" in value && Array.isArray(value.data)) {
        const bytes = Buffer.from(value.data);
        return [bytes.toString("hex"), bytes.toString("base64"), bytes.toString("base64url"), bytes.toString("latin1")];
      }
      return value;
    });
    for (const forbidden of [created.key, secret, secretBytes.toString("hex"), secretBytes.toString("base64"), secretBytes.toString("base64url")]) {
      expect(stored).not.toContain(forbidden);
    }
    const verifier = rows.find((candidate) => candidate.key_id === created.keyID)?.verifier ?? Buffer.alloc(0);
    expect(verifier).toHaveLength(32);
    for (const plainHash of [createHash("sha256").update(secret).digest(), createHash("sha256").update(created.key).digest(), createHash("sha256").update(secretBytes).digest()]) {
      expect(verifier.equals(plainHash)).toBe(false);
    }
  });

  it("records the last successful use without exposing the credential", async () => {
    const created = await createKey({ name: "backend" });
    expect(await status(created.key)).toBe(200);
    const listed = await call<{ apiKeys: { keyID: string; lastUsedAt: string | null }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: stack.key });
    const entry = listed.body.apiKeys.find((candidate) => candidate.keyID === created.keyID);
    expect(Date.parse(entry?.lastUsedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(created.createdAt));
    const wrongSecret = `${created.key.slice(0, -1)}${["A", "B"].find((character) => !created.key.endsWith(character))}`;
    const before = await database.query<{ last_used_at: Date | null }>("SELECT last_used_at FROM api_keys WHERE key_id = $1", [created.keyID]);
    expect(await status(wrongSecret)).toBe(401);
    const after = await database.query<{ last_used_at: Date | null }>("SELECT last_used_at FROM api_keys WHERE key_id = $1", [created.keyID]);
    expect(after.rows).toEqual(before.rows);
  });

  it("refuses a revoked key at its very next request", async () => {
    const created = await createKey({ name: "backend" });
    expect(await status(created.key)).toBe(200);
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${created.keyID}`, { key: stack.key })).status).toBe(204);
    expect(await status(created.key)).toBe(401);
    expect(await call(stack.service.url, "DELETE", `/v1/api-keys/${created.keyID}`, { key: stack.key })).toMatchObject({ status: 404, body: { error: "apiKeyNotFound" } });
    expect((await call(stack.service.url, "DELETE", "/v1/api-keys/not-a-key-id", { key: stack.key })).status).toBe(404);
  });

  it("refuses to revoke the Organization's last key that reaches every Assistant, even under concurrent revocations", async () => {
    const enrolledPath = `/v1/api-keys/${stack.organization.apiKey.keyID}`;
    const scoped = await createKey({ name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    expect(await call(stack.service.url, "DELETE", enrolledPath, { key: stack.key })).toMatchObject({ status: 409, body: { error: "lastFullAccessKey" } });
    expect(await status(stack.key)).toBe(200);
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${scoped.keyID}`, { key: stack.key })).status).toBe(204);
    const second = await createKey({ name: "second" });
    const statuses = await Promise.all([
      call(stack.service.url, "DELETE", enrolledPath, { key: second.key }).then((response) => response.status),
      call(stack.service.url, "DELETE", `/v1/api-keys/${second.keyID}`, { key: stack.key }).then((response) => response.status),
    ]);
    expect(statuses.filter((code) => code === 204)).toHaveLength(1);
    const { rows } = await database.query<{ full: number }>("SELECT count(*)::int AS full FROM api_keys WHERE organization_id = $1 AND assistant_ids IS NULL", [
      stack.organization.organizationID,
    ]);
    expect(rows).toEqual([{ full: 1 }]);
  });

  it("refuses a key revoked between its verification and the recording of its use", async () => {
    const created = await createKey({ name: "backend" });
    const principal = await authenticate(database, deriveKey(rootKey, verifierPurpose), created.key);
    expect(principal).toEqual({ credential: "apiKey", organizationID: stack.organization.organizationID, keyID: created.keyID, assistantIDs: null });
    await call(stack.service.url, "DELETE", `/v1/api-keys/${created.keyID}`, { key: stack.key });
    if (!principal || principal === "organizationPendingApproval") {
      throw new Error("The key did not authenticate");
    }
    expect(await recordUse(database, principal)).toBe(false);
  });

  it("lets the Organization replace and revoke its enrolled key", async () => {
    const replacement = await createKey({ name: "production backend" });
    const revoked = await call(stack.service.url, "DELETE", `/v1/api-keys/${stack.organization.apiKey.keyID}`, { key: replacement.key });
    expect(revoked.status).toBe(204);
    expect(await status(stack.key)).toBe(401);
    expect(await status(replacement.key)).toBe(200);
  });

  it("answers every missing, malformed, unknown or wrong credential with the same 401", async () => {
    const created = await createKey({ name: "backend" });
    const unknownKeyID = `wek_${"Z".repeat(22)}_${secretOf(created.key)}`;
    const headers = ["", "Basic abc", "Bearer", `Bearer  ${created.key}`, `Bearer ${created.key} extra`, `Bearer ${unknownKeyID}`, `Bearer ${created.key}x`];
    for (const authorization of headers) {
      const response = await serviceFetch(`${stack.service.url}/v1/assistants`, { headers: { authorization } });
      expect([response.status, await response.json()], authorization).toEqual([401, { error: "unauthenticated" }]);
    }
    expect((await serviceFetch(`${stack.service.url}/v1/assistants`, { headers: { authorization: `bearer ${created.key}` } })).status).toBe(200);
  });

  it("reserves key management and Assistant creation to keys that reach every Assistant", async () => {
    const scoped = await createKey({ name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    const attempts = [
      await call(stack.service.url, "POST", "/v1/api-keys", { key: scoped.key, body: { name: "wider" } }),
      await call(stack.service.url, "GET", "/v1/api-keys", { key: scoped.key }),
      await call(stack.service.url, "DELETE", `/v1/api-keys/${scoped.keyID}`, { key: scoped.key }),
      await call(stack.service.url, "POST", "/v1/assistants", { key: scoped.key, body: {} }),
    ];
    expect(attempts.map((attempt) => [attempt.status, attempt.body])).toEqual(attempts.map(() => [403, { error: "forbidden" }]));
    const { rows } = await database.query<{ last_used_at: Date | null }>("SELECT last_used_at FROM api_keys WHERE key_id = $1", [scoped.keyID]);
    expect(rows).toEqual([{ last_used_at: null }]);
  });

  it("limits a key only to existing Assistants of its own Organization", async () => {
    const other = await createTestOrganization(stack.service.url, "Other");
    const foreign = await createTestAssistant(stack.service.url, other.apiKey.key);
    for (const assistantIDs of [[foreign.assistantID], ["2f1b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"], [], ["not-a-uuid"], [stack.assistant.assistantID, foreign.assistantID], "all"]) {
      const response = await call(stack.service.url, "POST", "/v1/api-keys", { key: stack.key, body: { name: "scoped", assistantIDs } });
      expect(response.status, JSON.stringify(assistantIDs)).toBe(400);
    }
    const upper = stack.assistant.assistantID.toUpperCase();
    const twice = await call(stack.service.url, "POST", "/v1/api-keys", { key: stack.key, body: { name: "scoped", assistantIDs: [upper, stack.assistant.assistantID] } });
    expect(twice.status).toBe(400);
    const created = await createKey({ name: "scoped", assistantIDs: [upper] });
    expect(created.assistantIDs).toEqual([stack.assistant.assistantID]);
    expect(await status(created.key)).toBe(200);
    expect((await createKey({ name: "explicitly all", assistantIDs: null })).assistantIDs).toBeNull();
    expect((await call(stack.service.url, "POST", "/v1/api-keys", { key: stack.key, body: { name: "a\u0000b" } })).status).toBe(400);
  });

  it("keeps each Organization's keys to itself", async () => {
    const other = await createTestOrganization(stack.service.url, "Other");
    const listed = await call<{ apiKeys: { keyID: string }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: other.apiKey.key });
    expect(listed.body.apiKeys.map((entry) => entry.keyID)).toEqual([other.apiKey.keyID]);
    const revoke = await call(stack.service.url, "DELETE", `/v1/api-keys/${stack.organization.apiKey.keyID}`, { key: other.apiKey.key });
    expect(revoke).toMatchObject({ status: 404, body: { error: "apiKeyNotFound" } });
    expect(await status(stack.key)).toBe(200);
  });

  it("refuses a key whose stored scope or Organization was changed in the database", async () => {
    const scoped = await createKey({ name: "scoped", assistantIDs: [stack.assistant.assistantID] });
    await database.query("UPDATE api_keys SET assistant_ids = NULL WHERE key_id = $1", [scoped.keyID]);
    expect(await status(scoped.key)).toBe(401);
    const other = await createTestOrganization(stack.service.url, "Other");
    const moved = await createKey({ name: "moved" });
    await database.query("UPDATE api_keys SET organization_id = $2 WHERE key_id = $1", [moved.keyID, other.organizationID]);
    expect(await status(moved.key)).toBe(401);
  });
});
