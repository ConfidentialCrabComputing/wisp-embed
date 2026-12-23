import { randomUUID } from "node:crypto";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKeyring } from "../../src/rootKey.js";
import { placeHold } from "../../src/usageLedger.js";
import { call, createTestAssistant, createTestKey, createTestOrganization, testDocument } from "../helpers/api.js";
import { mintSessionToken } from "../helpers/sealed.js";
import { databaseURL, endUserID, rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const clients: AssistantClient[] = [];
const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const keyring = createKeyring(rootKey);

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

interface GroupState {
  usageGroupID: string;
  monthlyTokenLimit: number | null;
  limitSource: string;
  usedTokens: number;
  heldTokens: number;
  remainingTokens: number | null;
}

type Answer = { error?: string; issues?: { path: string }[] };

function nextUTCMonth(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

function groupHash(usageGroupID: string, organizationID = stack.organization.organizationID): Buffer {
  return keyring.usageGroupHash(organizationID, usageGroupID);
}

async function seed(usageGroupID: string, tokens: number, options: { assistantID?: string; at?: string } = {}): Promise<void> {
  await database.query(
    `INSERT INTO usage_records (turn_id, kind, attempt, organization_id, assistant_id, end_user_hash, usage_group_hash, model_id, input_tokens, cached_input_tokens, output_tokens, estimated, created_at)
     VALUES ($1, 'turn', 0, $2, $3, $4, $5, 'fake-model', $6, 0, 0, false, coalesce($7::timestamptz, now()))`,
    [randomUUID(), stack.organization.organizationID, options.assistantID ?? stack.assistant.assistantID, Buffer.alloc(32, 5), groupHash(usageGroupID), tokens, options.at ?? null],
  );
}

async function hold(usageGroupID: string, tokens: number): Promise<string> {
  const turnID = randomUUID();
  const scope = { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserHash: Buffer.alloc(32, 6), endUserKey: Buffer.alloc(32), browserKeyDigest: null, holderHash: Buffer.alloc(32, 6), usageGroupHash: groupHash(usageGroupID) };
  await placeHold(database, scope, turnID, tokens, 600);
  return turnID;
}

function policy(body?: unknown, key: string = stack.key) {
  if (body === undefined) {
    return call<Answer & { defaultMonthlyTokenLimit: number | null; required: boolean }>(stack.service.url, "GET", "/v1/usage-groups/policy", { key });
  }
  return call<Answer & { defaultMonthlyTokenLimit: number | null; required: boolean }>(stack.service.url, "PUT", "/v1/usage-groups/policy", { key, body });
}

function read(usageGroupIDs: unknown, key: string = stack.key) {
  return call<Answer & { month: string; groups: GroupState[] }>(stack.service.url, "POST", "/v1/usage-groups/read", { key, body: { usageGroupIDs } });
}

function limit(body: unknown, key: string = stack.key) {
  return call<Answer & { month: string; groups: GroupState[] }>(stack.service.url, "PUT", "/v1/usage-groups/limit", { key, body });
}

function report(body: unknown, key: string = stack.key) {
  return call<Answer & { rows: Record<string, unknown>[] }>(stack.service.url, "POST", "/v1/usage-groups/report", { key, body });
}

function conversationFor(assistantID: string, usageGroupID?: string) {
  const getSessionToken = () => mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID, usageGroupID, promptVariables: { plan: "pro" } });
  const client = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID, getSessionToken });
  clients.push(client);
  return client.startConversation();
}

describe("the limits of usage groups", () => {
  it("keep a default and the limit of each group by hash, read with this month's used and held tokens, for full-access credentials only", async () => {
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument());
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "one Assistant", assistantIDs: [stack.assistant.assistantID] });
    expect((await policy()).body).toEqual({ defaultMonthlyTokenLimit: null, required: false });
    expect((await policy(undefined, restricted.key)).status).toBe(200);
    expect((await policy({ defaultMonthlyTokenLimit: 1, required: false }, restricted.key)).body.error).toBe("forbidden");
    expect((await read(["cabinet-a"], restricted.key)).body.error).toBe("forbidden");
    expect((await limit({ usageGroupID: "cabinet-a", monthlyTokenLimit: 1 }, restricted.key)).body.error).toBe("forbidden");
    for (const body of [{ defaultMonthlyTokenLimit: -1, required: false }, { defaultMonthlyTokenLimit: 1_000_000_000_001, required: false }, { defaultMonthlyTokenLimit: 1.5, required: false }, { defaultMonthlyTokenLimit: 10 }, { defaultMonthlyTokenLimit: 10, required: false, usageGroupID: "x" }]) {
      expect((await policy(body)).body.error).toBe("invalidRequest");
    }
    expect((await policy({ defaultMonthlyTokenLimit: 1_000, required: false })).body).toEqual({ defaultMonthlyTokenLimit: 1_000, required: false });
    await seed("cabinet-a", 200);
    await seed("cabinet-a", 100, { assistantID: other.assistantID });
    await seed("cabinet-a", 5_000, { at: "2026-01-15T10:00:00Z" });
    await hold("cabinet-a", 50);
    const month = new Date().toISOString().slice(0, 7);
    expect((await read(["cabinet-b", "cabinet-a"])).body).toEqual({
      month,
      groups: [
        { usageGroupID: "cabinet-b", monthlyTokenLimit: 1_000, limitSource: "default", usedTokens: 0, heldTokens: 0, remainingTokens: 1_000 },
        { usageGroupID: "cabinet-a", monthlyTokenLimit: 1_000, limitSource: "default", usedTokens: 300, heldTokens: 50, remainingTokens: 650 },
      ],
    });
    expect((await limit({ usageGroupID: "cabinet-a", monthlyTokenLimit: 320 })).body.groups).toEqual([{ usageGroupID: "cabinet-a", monthlyTokenLimit: 320, limitSource: "group", usedTokens: 300, heldTokens: 50, remainingTokens: 0 }]);
    const stored = await database.query("SELECT * FROM usage_group_limits WHERE organization_id = $1", [stack.organization.organizationID]);
    expect(stored.rows).toEqual([{ organization_id: stack.organization.organizationID, usage_group_hash: groupHash("cabinet-a"), monthly_token_limit: "320" }]);
    expect((await limit({ usageGroupID: "cabinet-a", monthlyTokenLimit: null })).body.groups[0]?.limitSource).toBe("default");
    expect((await policy({ defaultMonthlyTokenLimit: null, required: false })).status).toBe(200);
    expect((await read(["cabinet-a"])).body.groups).toEqual([{ usageGroupID: "cabinet-a", monthlyTokenLimit: null, limitSource: "none", usedTokens: 300, heldTokens: 50, remainingTokens: null }]);
    const answer = JSON.stringify((await read(["cabinet-a"])).body);
    expect(answer).not.toContain(groupHash("cabinet-a").toString("hex"));
    expect(answer).not.toContain(groupHash("cabinet-a").toString("base64"));
    for (const usageGroupIDs of [[], ["cabinet-a", "cabinet-a"], [""], Array.from({ length: 101 }, (_, index) => `cabinet-${index}`)]) {
      expect((await read(usageGroupIDs)).body.error).toBe("invalidRequest");
    }
    expect((await limit({ usageGroupID: "cabinet-a", monthlyTokenLimit: -1 })).body.error).toBe("invalidRequest");
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere");
    expect((await limit({ usageGroupID: "cabinet-a", monthlyTokenLimit: 7 }, elsewhere.apiKey.key)).body.groups).toEqual([{ usageGroupID: "cabinet-a", monthlyTokenLimit: 7, limitSource: "group", usedTokens: 0, heldTokens: 0, remainingTokens: 7 }]);
    expect((await read(["cabinet-a"])).body.groups[0]?.limitSource).toBe("none");
    const longIDs = Array.from({ length: 100 }, (_, index) => `${"🗂".repeat(250)}${index}`);
    expect((await read(longIDs)).body.groups).toHaveLength(100);
  });

  it("refuse the Turns of a group at its limit on every Assistant, counting live holds, until the next UTC month, and leave other groups and ungrouped tokens alone", { timeout: 60_000 }, async () => {
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument());
    const refused = { status: "limit", scope: "usageGroupMonth", retryAt: nextUTCMonth() };
    await seed("full", 100, { assistantID: other.assistantID });
    expect((await limit({ usageGroupID: "full", monthlyTokenLimit: 100 })).status).toBe(200);
    expect(await conversationFor(stack.assistant.assistantID, "full").sendMessage("Hi")).toEqual(refused);
    expect(await conversationFor(stack.assistant.assistantID, "spare").sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect((await policy({ defaultMonthlyTokenLimit: 0, required: false })).status).toBe(200);
    expect(await conversationFor(stack.assistant.assistantID, "spare").sendMessage("Again")).toEqual(refused);
    expect(await conversationFor(stack.assistant.assistantID).sendMessage("Alone")).toMatchObject({ status: "completed" });
    expect((await limit({ usageGroupID: "full", monthlyTokenLimit: 1_000_000 })).status).toBe(200);
    expect(await conversationFor(other.assistantID, "full").sendMessage("Raised")).toMatchObject({ status: "completed" });
    expect((await limit({ usageGroupID: "held", monthlyTokenLimit: 50 })).status).toBe(200);
    const held = await hold("held", 50);
    expect(await conversationFor(stack.assistant.assistantID, "held").sendMessage("Held")).toEqual(refused);
    await database.query("DELETE FROM usage_holds WHERE turn_id = $1", [held]);
    expect(await conversationFor(stack.assistant.assistantID, "held").sendMessage("Freed")).toMatchObject({ status: "completed" });
  });

  it("store a hold with its usage group, and none without", async () => {
    const grouped = await hold("cabinet-a", 10);
    const scope = { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserHash: Buffer.alloc(32, 6), endUserKey: Buffer.alloc(32), browserKeyDigest: null, holderHash: Buffer.alloc(32, 6), usageGroupHash: null };
    const ungrouped = randomUUID();
    await placeHold(database, scope, ungrouped, 10, 600);
    const { rows } = await database.query<{ turn_id: string; usage_group_hash: Buffer | null }>("SELECT turn_id, usage_group_hash FROM usage_holds WHERE turn_id = ANY($1::uuid[])", [[grouped, ungrouped]]);
    expect(new Map(rows.map((row) => [row.turn_id, row.usage_group_hash]))).toEqual(new Map([[grouped, groupHash("cabinet-a")], [ungrouped, null]]));
    await expect(database.query("INSERT INTO usage_holds (turn_id, organization_id, assistant_id, end_user_hash, usage_group_hash, tokens, expires_at) VALUES ($1, $2, $3, $4, $5, 1, now())", [randomUUID(), stack.organization.organizationID, stack.assistant.assistantID, Buffer.alloc(32), Buffer.alloc(31)])).rejects.toThrow("usage_holds_usage_group_hash_check");
  });
});

describe("a required usage group", () => {
  it("is refused at mint without a group, and a token minted before without one is refused once the Organization requires it", async () => {
    const assistantID = stack.assistant.assistantID;
    const mint = (usageGroupID?: string) => call<Answer & { token: string }>(stack.service.url, "POST", `/v1/assistants/${assistantID}/session-tokens`, { key: stack.key, body: { endUserID, usageGroupID, promptVariables: { plan: "pro" } } });
    const listed = (token: string) => call<Answer>(stack.service.url, "GET", `/v1/assistants/${assistantID}/conversations`, { key: token });
    const before = (await mint()).body.token;
    const grouped = (await mint("cabinet-a")).body.token;
    expect((await policy({ defaultMonthlyTokenLimit: null, required: true })).status).toBe(200);
    const refusal = await mint();
    expect([refusal.status, refusal.body.issues?.map((issue) => issue.path)]).toEqual([400, ["usageGroupID"]]);
    expect((await mint("cabinet-b")).status).toBe(201);
    const stale = await listed(before);
    expect([stale.status, stale.body.error]).toEqual([401, "tokenExpired"]);
    expect((await listed(grouped)).status).toBe(200);
    expect((await policy({ defaultMonthlyTokenLimit: null, required: false })).status).toBe(200);
    expect((await listed(before)).status).toBe(200);
  });

  it("makes the browser SDK renew a token minted before without a group, once", async () => {
    const assistantID = stack.assistant.assistantID;
    const token: { usageGroupID?: string } = {};
    let mints = 0;
    const getSessionToken = () => {
      mints += 1;
      return mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID, usageGroupID: token.usageGroupID, promptVariables: { plan: "pro" } });
    };
    const client = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID, getSessionToken });
    clients.push(client);
    await client.listConversations();
    expect((await policy({ defaultMonthlyTokenLimit: null, required: true })).status).toBe(200);
    token.usageGroupID = "cabinet-a";
    await client.listConversations();
    expect(mints).toBe(2);
    expect((await policy({ defaultMonthlyTokenLimit: null, required: false })).status).toBe(200);
  });
});

describe("the usage report of usage groups", () => {
  it("answers for the named groups only, a restricted key for its own Assistants only", async () => {
    const other = await createTestAssistant(stack.service.url, stack.key, testDocument());
    await seed("cabinet-a", 100, { at: "2026-03-02T10:00:00Z" });
    await seed("cabinet-a", 40, { assistantID: other.assistantID, at: "2026-03-02T11:00:00Z" });
    await seed("cabinet-b", 70, { at: "2026-03-02T10:00:00Z" });
    const period = { from: "2026-03-01", to: "2026-03-31", granularity: "month" };
    const full = await report({ ...period, usageGroupIDs: ["cabinet-a"] });
    expect(full.body.rows.map((row) => [row.usageGroupID, row.assistantID, row.inputTokens]).sort()).toEqual(
      [
        ["cabinet-a", stack.assistant.assistantID, 100],
        ["cabinet-a", other.assistantID, 40],
      ].sort(),
    );
    const restricted = await createTestKey(stack.service.url, stack.key, { name: "one Assistant", assistantIDs: [other.assistantID] });
    expect((await report({ ...period, usageGroupIDs: ["cabinet-a"] }, restricted.key)).body.rows.map((row) => row.inputTokens)).toEqual([40]);
    for (const body of [{ ...period, usageGroupIDs: [] }, { ...period, usageGroupIDs: ["cabinet-a"], endUserIDs: [endUserID] }, { ...period }]) {
      expect((await report(body)).body.error).toBe("invalidRequest");
    }
  });
});
