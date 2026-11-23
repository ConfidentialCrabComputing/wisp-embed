import { randomUUID } from "node:crypto";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { reconcileWithdrawnModel } from "../../src/assistants.js";
import { loadCatalogue } from "../../src/catalogue.js";
import type { ServiceLogRecord } from "../../src/log.js";
import { conversationScope, sealHistoryStart, sealTitle } from "../../src/entryCodec.js";
import { createKeyring } from "../../src/rootKey.js";
import { StoredDataIntegrityError } from "../../src/sealedBox.js";
import type { RunningService } from "../../src/service.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, operatorToken } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { fixtureCataloguePath, modelRequests, rootKey, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";

const fresh = isolatedDatabase("wisp_embed_tampering");
const refused = [500, { error: "storedDataIntegrity" }];
const secret = "TamperMarker-5d2e";

interface Party {
  organizationID: string;
  key: string;
  assistantIDs: string[];
}

interface EndUser {
  assistantID: string;
  path: string;
  token: () => Promise<string>;
}

let database: pg.Pool;
let fake: FakeProxy;
let service: RunningService;
let logs: ServiceLogRecord[] = [];

async function party(name: string): Promise<Party> {
  const organization = await createTestOrganization(service.url, name);
  const key = organization.bootstrapKey.key;
  const assistantIDs = [(await createTestAssistant(service.url, key)).assistantID, (await createTestAssistant(service.url, key)).assistantID];
  return { organizationID: organization.organizationID, key, assistantIDs };
}

function endUser(owner: Party, assistantID: string, endUserID: string): EndUser {
  const token = async () => (await mintSessionToken({ serviceURL: service.url, apiKey: owner.key, assistantID, endUserID, promptVariables: { plan: "pro" } })).token;
  return { assistantID, path: `/v1/assistants/${assistantID}/conversations`, token };
}

async function send(user: EndUser, method: string, path: string, body?: unknown): Promise<[number, unknown]> {
  const headers = { authorization: `Bearer ${await user.token()}`, "content-type": "application/json" };
  const response = await serviceFetch(`${service.url}${user.path}${path}`, { method, headers, body: JSON.stringify(body) });
  const text = await response.text();
  if (!text.startsWith("{")) {
    return [response.status, text];
  }
  return [response.status, JSON.parse(text)];
}

async function conversation(user: EndUser): Promise<string> {
  const conversationID = randomUUID();
  await send(user, "POST", `/${conversationID}/turns`, { message: { text: `${secret} question` }, createsConversation: true });
  const titleOf = async () => ((await send(user, "GET", `/${conversationID}`))[1] as { title?: string }).title;
  await waitFor(async () => (await titleOf()) === `${secret} answer`);
  expect(await titleOf()).toBe(`${secret} answer`);
  return conversationID;
}

async function emptyConversation(owner: Party, assistantID: string, endUserID: string): Promise<string> {
  const conversationID = randomUUID();
  const scope = conversationScope(createKeyring(rootKey), { organizationID: owner.organizationID, assistantID, endUserID });
  await database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, $5)", [
    conversationID,
    owner.organizationID,
    assistantID,
    scope.endUserHash,
    sealTitle({ ...scope, conversationID }, { state: "untitled", title: "" }),
  ]);
  return conversationID;
}

async function copyEntry(from: [string, number], to: [string, number]): Promise<void> {
  await database.query("UPDATE conversation_entries SET content = (SELECT content FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = $2) WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $3) AND sequence = $4", [
    ...from,
    ...to,
  ]);
}

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 2 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

beforeEach(async () => {
  fake = await startFakeProxy();
  fake.set({ deltas: [`${secret} answer`] });
  logs = [];
  service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url }), (record) => logs.push(record));
});

afterEach(async () => {
  await service.close();
  await fake.close();
  expect(JSON.stringify(logs)).not.toContain(secret);
});

describe("a row moved or altered in PostgreSQL", () => {
  it("refuses an entry moved to another position, Conversation, End User, Assistant or Organization", async () => {
    const first = await party("First");
    const second = await party("Second");
    const [a1, a2] = first.assistantIDs as [string, string];
    const owner = endUser(first, a1, "owner");
    const targets: [EndUser, string][] = [];
    for (const user of [owner, endUser(first, a1, "neighbour"), endUser(first, a2, "owner"), endUser(second, second.assistantIDs[0] ?? "", "owner")]) {
      targets.push([user, await conversation(user)]);
    }
    const source = await conversation(owner);
    await copyEntry([source, 1], [source, 2]);
    expect(await send(owner, "GET", `/${source}`)).toEqual(refused);
    for (const [user, conversationID] of targets) {
      await copyEntry([source, 1], [conversationID, 1]);
      expect(await send(user, "GET", `/${conversationID}`)).toEqual(refused);
    }
  });

  it("refuses a Conversation moved to another End User, Assistant or Organization, and a title moved or replaced by an entry", async () => {
    const first = await party("First");
    const second = await party("Second");
    const [a1, a2] = first.assistantIDs as [string, string];
    const owner = endUser(first, a1, "owner");
    const neighbour = endUser(first, a1, "neighbour");
    const elsewhere = endUser(second, second.assistantIDs[0] ?? "", "owner");
    const hashOf = async (conversationID: string) => (await database.query<{ hash: Buffer }>("SELECT end_user_hash AS hash FROM conversations WHERE conversation_id = $1", [conversationID])).rows[0]?.hash;
    const neighbourHash = await hashOf(await conversation(neighbour));
    const elsewhereHash = await hashOf(await conversation(elsewhere));

    const toNeighbour = await conversation(owner);
    await database.query("UPDATE conversations SET end_user_hash = $2 WHERE conversation_id = $1", [toNeighbour, neighbourHash]);
    expect(await send(neighbour, "GET", "")).toEqual(refused);
    expect(await send(neighbour, "GET", `/${toNeighbour}`)).toEqual(refused);

    const toAssistant = await conversation(owner);
    await database.query("UPDATE conversations SET assistant_id = $2 WHERE conversation_id = $1", [toAssistant, a2]);
    expect(await send(endUser(first, a2, "owner"), "GET", `/${toAssistant}`)).toEqual(refused);

    const toOrganization = await conversation(owner);
    const mover = await database.connect();
    try {
      await mover.query("SET session_replication_role = replica");
      await mover.query("UPDATE conversation_entries SET organization_id = $2 WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [toOrganization, second.organizationID]);
      await mover.query("UPDATE conversations SET organization_id = $2, assistant_id = $3, end_user_hash = $4 WHERE conversation_id = $1", [
        toOrganization,
        second.organizationID,
        elsewhere.assistantID,
        elsewhereHash,
      ]);
    } finally {
      await mover.query("RESET session_replication_role");
      mover.release();
    }
    expect(await send(elsewhere, "GET", `/${toOrganization}`)).toEqual(refused);

    const titled = await conversation(owner);
    await database.query("UPDATE conversations SET title = (SELECT title FROM conversations WHERE conversation_id = $2) WHERE conversation_id = $1", [titled, await conversation(owner)]);
    expect(await send(owner, "GET", `/${titled}`)).toEqual(refused);
    const entryAsTitle = await conversation(owner);
    await database.query("UPDATE conversations SET title = (SELECT content FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 1) WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [entryAsTitle]);
    expect(await send(owner, "GET", `/${entryAsTitle}`)).toEqual(refused);
  });

  it("refuses, for the next Turn and storing nothing, a Contextual Update or history start moved to another position or Conversation or replaced by another record", async () => {
    const first = await party("First");
    const [assistantID = ""] = first.assistantIDs;
    const owner = endUser(first, assistantID, "owner");
    const [target, other] = [await conversation(owner), await conversation(owner)];
    for (const [conversationID, text] of [[target, "first"], [target, "second"], [other, "elsewhere"]] as const) {
      expect((await send(owner, "POST", `/${conversationID}/contextual-updates`, { contextualUpdates: [`${secret} ${text}`] }))[0]).toBe(204);
    }
    const turn = () => send(owner, "POST", `/${target}/turns`, { message: { text: "Next" } });
    const entries = async () => (await database.query("SELECT 1 FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [target])).rows.length;
    const stored = await entries();
    const update = async (sequence: number, sql: string, parameters: unknown[]) => database.query(`UPDATE contextual_updates SET content = (${sql}) WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = ${sequence}`, [target, ...parameters]);
    const original = (await database.query<{ content: Buffer }>("SELECT content FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 2", [target])).rows[0]?.content;
    for (const [sql, parameters] of [
      ["SELECT content FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 1", []],
      ["SELECT content FROM contextual_updates WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $2) AND sequence = 1", [other]],
      ["SELECT content FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 1", []],
    ] as const) {
      await update(2, sql, [...parameters]);
      expect(await turn()).toEqual(refused);
      expect(await entries()).toBe(stored);
    }
    await update(2, "SELECT $2::bytea", [original]);
    const scope = conversationScope(createKeyring(rootKey), { organizationID: first.organizationID, assistantID, endUserID: "owner" });
    const setStart = (value: Buffer | null) => database.query("UPDATE conversations SET history_start = $2 WHERE conversation_id = $1", [target, value]);
    for (const misplaced of [sealHistoryStart({ ...scope, conversationID: other }, 1), (await database.query<{ title: Buffer }>("SELECT title FROM conversations WHERE conversation_id = $1", [target])).rows[0]?.title ?? null]) {
      await setStart(misplaced);
      expect(await turn()).toEqual(refused);
      expect(await entries()).toBe(stored);
    }
    await setStart(sealHistoryStart({ ...scope, conversationID: target }, 1));
    expect((await turn())[0]).toBe(200);
  });

  it("refuses an empty Conversation moved to another End User or Assistant, for reading and for a Turn", async () => {
    const first = await party("First");
    const [a1, a2] = first.assistantIDs as [string, string];
    const neighbour = endUser(first, a1, "neighbour");
    const sibling = endUser(first, a2, "owner");
    const neighbourConversation = await conversation(neighbour);
    for (const [user, change, value] of [
      [neighbour, "end_user_hash = (SELECT end_user_hash FROM conversations WHERE conversation_id = $2)", neighbourConversation],
      [sibling, "assistant_id = $2", a2],
    ] as const) {
      const conversationID = await emptyConversation(first, a1, "owner");
      await database.query(`UPDATE conversations SET ${change} WHERE conversation_id = $1`, [conversationID, value]);
      expect(await send(user, "GET", `/${conversationID}`)).toEqual(refused);
      expect(await send(user, "POST", `/${conversationID}/turns`, { message: { text: "Hi" } })).toEqual(refused);
    }
    expect(modelRequests(fake)).toHaveLength(1);
  });

  it("refuses a lease no Turn wrote, on an empty or a completed Conversation, without recording a failure", async () => {
    const first = await party("First");
    const owner = endUser(first, first.assistantIDs[0] ?? "", "owner");
    const empty = await emptyConversation(first, first.assistantIDs[0] ?? "", "owner");
    const completed = await conversation(owner);
    const [, record] = await send(owner, "GET", `/${completed}`);
    const completedTurnID = (record as { entries: { turnID: string }[] }).entries.at(-1)?.turnID;
    for (const [conversationID, turnID] of [
      [empty, "7d6c5b4a-3f2e-4d1c-9b8a-7f6e5d4c3b2a"],
      [completed, completedTurnID],
    ]) {
      await database.query("UPDATE conversations SET turn_id = $2, turn_expires_at = now() - interval '1 second' WHERE conversation_id = $1", [conversationID, turnID]);
      const { rows } = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID]);
      expect(await send(owner, "POST", `/${conversationID}/turns`, { message: { text: "Hi" } })).toEqual(refused);
      expect((await database.query<{ count: number }>("SELECT count(*)::int AS count FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID])).rows).toEqual(rows);
    }
  });

  it("refuses a flipped, truncated, extended or unknown-version entry, and serves it again once restored", async () => {
    const first = await party("First");
    const owner = endUser(first, first.assistantIDs[0] ?? "", "owner");
    const conversationID = await conversation(owner);
    const { rows } = await database.query<{ content: Buffer }>("SELECT content FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 2", [conversationID]);
    const original = rows[0]?.content ?? Buffer.alloc(0);
    const flipped = Buffer.from(original);
    flipped[40] = (flipped[40] ?? 0) ^ 0x01;
    const variants = [flipped, original.subarray(0, original.length - 1), original.subarray(0, 20), Buffer.concat([original, Buffer.from([0])]), Buffer.concat([Buffer.from([2]), original.subarray(1)])];
    for (const variant of variants) {
      await database.query("UPDATE conversation_entries SET content = $2 WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 2", [conversationID, variant]);
      expect(await send(owner, "GET", `/${conversationID}`)).toEqual(refused);
    }
    await database.query("UPDATE conversation_entries SET content = $2 WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 2", [conversationID, original]);
    expect((await send(owner, "GET", `/${conversationID}`))[0]).toBe(200);
  });

  it("refuses an Assistant document, Organization name or API key name moved to another record, and still starts", async () => {
    const first = await party("First");
    const second = await party("Second");
    const [a1, a2] = first.assistantIDs as [string, string];
    const copyDocument = (from: string, to: string) => database.query("UPDATE assistants SET document = (SELECT document FROM assistants WHERE assistant_id = $1) WHERE assistant_id = $2", [from, to]);
    const minted = await endUser(first, a2, "owner").token();
    await copyDocument(a1, a2);
    const reply = (response: { status: number; body: unknown }) => [response.status, response.body];
    expect(reply(await call(service.url, "GET", `/v1/assistants/${a2}`, { key: first.key }))).toEqual(refused);
    expect(reply(await call(service.url, "POST", `/v1/assistants/${a2}/session-tokens`, { key: first.key, body: { endUserID: "owner" } }))).toEqual(refused);
    expect(await send({ ...endUser(first, a2, "owner"), token: async () => minted }, "POST", `/${randomUUID()}/turns`, { message: { text: "Hi" }, createsConversation: true })).toEqual(refused);
    await expect(reconcileWithdrawnModel(database, createKeyring(rootKey), loadCatalogue(fixtureCataloguePath), a2)).rejects.toThrow(StoredDataIntegrityError);
    await copyDocument(a1, second.assistantIDs[0] ?? "");
    expect(reply(await call(service.url, "GET", "/v1/assistants", { key: second.key }))).toEqual(refused);

    await database.query("UPDATE organizations SET name = (SELECT name FROM organizations WHERE organization_id = $1) WHERE organization_id = $2", [first.organizationID, second.organizationID]);
    const limit = await call(service.url, "PUT", `/v1/operator/organizations/${second.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 5 } });
    expect(reply(limit)).toEqual(refused);
    const { rows } = await database.query<{ limit: string }>("SELECT monthly_token_limit AS limit FROM organizations WHERE organization_id = $1", [second.organizationID]);
    expect(rows).toEqual([{ limit: "1000000000" }]);

    const scoped = await createTestKey(service.url, first.key, { name: secret, assistantIDs: [a1] });
    await database.query("UPDATE api_keys SET name = (SELECT name FROM api_keys WHERE key_id = $1) WHERE key_id <> $1 AND organization_id = $2", [scoped.keyID, first.organizationID]);
    expect(reply(await call(service.url, "GET", "/v1/api-keys", { key: first.key }))).toEqual(refused);

    const restarted = await startTestService(serviceConfig(fake, { databaseURL: fresh.url }), () => undefined);
    expect((await call(restarted.url, "GET", `/v1/assistants/${a1}`, { key: first.key })).status).toBe(200);
    await restarted.close();
  });
});
