import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { createKeyring } from "../../src/rootKey.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument } from "../helpers/api.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { databaseURL, endUserID, postTurn, rootKey, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const keyring = createKeyring(rootKey);
const webmClip = new Uint8Array(readFileSync(new URL("../../../../evals/dictation/data/clips/en-1-sarah.webm", import.meta.url)));
const route = "/v1/usage/end-users";

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

interface Seeded {
  organizationID?: string;
  assistantID?: string;
  endUser: string;
  group?: string;
  modelID?: string;
  tokens?: [number, number, number];
  at?: string;
}

async function seed(row: Seeded): Promise<void> {
  const organizationID = row.organizationID ?? stack.organization.organizationID;
  let groupHash: Buffer | null = null;
  if (row.group !== undefined) {
    groupHash = keyring.usageGroupHash(organizationID, row.group);
  }
  const [input, cached, output] = row.tokens ?? [100, 0, 10];
  await database.query(
    `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
     VALUES ($1, 'turn', 0, $2, $3, $4, $5, $6, $7, $8, $9, false, $10)`,
    [randomUUID(), organizationID, row.assistantID ?? stack.assistant.assistantID, keyring.endUserHash(organizationID, row.endUser), groupHash, row.modelID ?? "fake-model", input, cached, output, row.at ?? "2026-03-02T10:00:00Z"],
  );
}

function report(body: unknown, key: string | undefined = stack.key) {
  return call<{ rows: Record<string, unknown>[]; error?: string; issues?: { path: string }[] }>(stack.service.url, "POST", route, { key, body });
}

function totals(tokens: [number, number, number], records = 1) {
  return { inputTokens: tokens[0], cachedInputTokens: tokens[1], outputTokens: tokens[2], dictatedSeconds: 0, records, estimatedRecords: 0, unpricedRecords: 0, costUSD: expect.any(Number) };
}

function escapedAstral(json: string): string {
  return json.replace(/[\u{10000}-\u{10ffff}]/gu, (character) => `\\u${character.charCodeAt(0).toString(16)}\\u${character.charCodeAt(1).toString(16)}`);
}

describe("usage groups", () => {
  it("files a Turn, its title and a dictation under the token's usage group, and a later group only for later usage", { timeout: 60_000 }, async () => {
    expect((await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ dictation: true }) })).status).toBe(200);
    const mint = async (usageGroupID?: string) => (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID: stack.assistant.assistantID, endUserID, usageGroupID, promptVariables: { plan: "pro" } })).token;
    const ledger = async () =>
      (await database.query<{ kind: string; group: Buffer | null }>("SELECT kind, usage_group_hash AS group FROM usage_records WHERE organization_id = $1 ORDER BY created_at, kind DESC", [stack.organization.organizationID])).rows;
    const send = async (token: string, text: string) => (await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, randomUUID()), JSON.stringify({ message: { text }, createsConversation: true }), token)).text();
    const first = await mint("cabinet-a");
    expect(await send(first, "Hi")).toContain("turn.completed");
    await waitFor(async () => (await ledger()).length === 2);
    const clip = await serviceFetch(`${stack.service.url}/v1/assistants/${stack.assistant.assistantID}/dictations`, { method: "POST", headers: { "content-type": "audio/webm", authorization: `Bearer ${first}` }, body: webmClip });
    expect(clip.status).toBe(200);
    await send(await mint("cabinet-b"), "Again");
    await send(await mint(), "Alone");
    await waitFor(async () => (await ledger()).length === 7);
    const named = new Map(["cabinet-a", "cabinet-b"].map((name) => [keyring.usageGroupHash(stack.organization.organizationID, name).toString("hex"), name]));
    const rows = (await ledger()).map((row) => [row.kind, named.get(row.group?.toString("hex") ?? "") ?? row.group]);
    expect(rows.slice(0, 3)).toEqual([
      ["turn", "cabinet-a"],
      ["title", "cabinet-a"],
      ["dictation", "cabinet-a"],
    ]);
    expect(rows.slice(3).map((row) => JSON.stringify(row)).sort()).toEqual(['["title","cabinet-b"]', '["title",null]', '["turn","cabinet-b"]', '["turn",null]']);
  });

  it("reads the usage of the named End Users and usage groups, under the caller's own IDs, in the order asked", async () => {
    const organizationID = stack.organization.organizationID;
    const first = stack.assistant.assistantID;
    const second = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere");
    const elsewhereAssistant = (await createTestAssistant(stack.service.url, elsewhere.apiKey.key)).assistantID;
    await seed({ endUser: "alice", group: "cabinet-1", tokens: [100, 40, 10] });
    await seed({ endUser: "alice", group: "cabinet-1", tokens: [50, 0, 5], at: "2026-03-02T23:00:00Z" });
    await seed({ endUser: "bob", group: "cabinet-1", assistantID: second, modelID: "fake-other", tokens: [200, 0, 20] });
    await seed({ endUser: "alice", tokens: [7, 0, 7], at: "2026-03-03T08:00:00Z" });
    await seed({ endUser: "carol", group: "cabinet-2", tokens: [9, 0, 9] });
    await seed({ endUser: "alice", group: "cabinet-1", tokens: [1_000, 0, 100], at: "2026-03-04T00:00:00Z" });
    await seed({ organizationID: elsewhere.organizationID, assistantID: elsewhereAssistant, endUser: "alice", group: "cabinet-1", tokens: [5_000, 0, 500] });
    const full = await report({ from: "2026-03-02", to: "2026-03-03", endUserIDs: ["alice", "nobody"], usageGroupIDs: ["cabinet-1", "alice"] });
    const groupRows = [
      { usageGroupID: "cabinet-1", bucket: "2026-03-02", assistantID: first, modelID: "fake-model", ...totals([150, 40, 15], 2) },
      { usageGroupID: "cabinet-1", bucket: "2026-03-02", assistantID: second, modelID: "fake-other", ...totals([200, 0, 20]) },
    ].sort((left, right) => left.assistantID.localeCompare(right.assistantID));
    expect([full.status, full.body]).toEqual([
      200,
      {
        from: "2026-03-02",
        to: "2026-03-03",
        granularity: "day",
        rows: [
          { endUserID: "alice", bucket: "2026-03-02", assistantID: first, modelID: "fake-model", ...totals([150, 40, 15], 2) },
          { endUserID: "alice", bucket: "2026-03-03", assistantID: first, modelID: "fake-model", ...totals([7, 0, 7]) },
          ...groupRows,
        ],
      },
    ]);
    const serialized = JSON.stringify(full.body);
    const hashes = ["alice", "nobody"].map((name) => keyring.endUserHash(organizationID, name)).concat(keyring.usageGroupHash(organizationID, "cabinet-1"));
    expect(hashes.flatMap((hash) => [hash.toString("hex"), hash.toString("base64")]).filter((encoded) => serialized.includes(encoded))).toEqual([]);
    expect(serialized).not.toContain("nobody");
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "first only", assistantIDs: [first] });
    const scoped = await report({ from: "2026-03-02", to: "2026-03-03", granularity: "month", usageGroupIDs: ["cabinet-1"] }, restricted.key);
    expect(scoped.body.rows).toEqual([{ usageGroupID: "cabinet-1", bucket: "2026-03-01", assistantID: first, modelID: "fake-model", ...totals([150, 40, 15], 2) }]);
    await expect(database.query("UPDATE usage_records SET usage_group_hash = $1 WHERE organization_id = $2", [Buffer.alloc(31), organizationID])).rejects.toThrow("usage_records_usage_group_hash_length");
    const foreign = await call<{ rows: unknown[] }>(stack.service.url, "POST", route, { key: elsewhere.apiKey.key, body: { from: "2026-03-02", to: "2026-03-03", endUserIDs: ["bob"], usageGroupIDs: ["cabinet-2"] } });
    expect([foreign.status, foreign.body.rows]).toEqual([200, []]);
  });

  it("refuses a request that names no ID, too many, the same twice, an unknown field or a bad period, and one without an API key", async () => {
    const refused = async (body: unknown) => {
      const answer = await report(body);
      return [answer.status, answer.body.error, answer.body.issues?.map((issue) => issue.path)];
    };
    const period = { from: "2026-03-02", to: "2026-03-03" };
    const numberedIDs = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
    expect(await refused(period)).toEqual([400, "invalidRequest", [""]]);
    expect(await refused({ ...period, endUserIDs: [], usageGroupIDs: [] })).toEqual([400, "invalidRequest", [""]]);
    expect(await refused({ ...period, endUserIDs: numberedIDs(60, "user"), usageGroupIDs: numberedIDs(41, "group") })).toEqual([400, "invalidRequest", [""]]);
    expect(await refused({ ...period, usageGroupIDs: numberedIDs(101, "group") })).toEqual([400, "invalidRequest", ["usageGroupIDs"]]);
    expect(await refused({ ...period, endUserIDs: ["alice", "alice"] })).toEqual([400, "invalidRequest", ["endUserIDs"]]);
    expect(await refused({ ...period, usageGroupIDs: ["x".repeat(257)] })).toEqual([400, "invalidRequest", ["usageGroupIDs.0"]]);
    expect(await refused({ ...period, usageGroupIDs: [""] })).toEqual([400, "invalidRequest", ["usageGroupIDs.0"]]);
    expect(await refused({ ...period, endUserIDs: ["alice"], organizationID: stack.organization.organizationID })).toEqual([400, "invalidRequest", [""]]);
    expect(await refused({ from: "2026-03-04", to: "2026-03-03", endUserIDs: ["alice"] })).toEqual([400, "invalidRequest", ["to"]]);
    expect(await refused({ from: "2026-03-01", to: "2026-04-01", granularity: "hour", endUserIDs: ["alice"] })).toEqual([400, "invalidRequest", ["to"]]);
    expect((await call(stack.service.url, "POST", route, { body: { ...period, endUserIDs: ["alice"] } })).status).toBe(401);
    expect((await report({ ...period, endUserIDs: ["alice"] }, await stack.token())).status).toBe(401);
  });

  it("takes 100 of the longest IDs, escaped as a strict JSON encoder writes them", async () => {
    const longest = Array.from({ length: 50 }, (_, index) => `${String.fromCodePoint(0x1f600 + index)}${"😀".repeat(255)}`);
    const escaped = escapedAstral(JSON.stringify({ from: "2026-03-02", to: "2026-03-03", endUserIDs: longest, usageGroupIDs: longest }));
    expect(escaped.length).toBeGreaterThan(300_000);
    const answer = await call<{ rows: unknown[] }>(stack.service.url, "POST", route, { key: stack.key, rawBody: escaped });
    expect([answer.status, answer.body.rows]).toEqual([200, []]);
  });
});
