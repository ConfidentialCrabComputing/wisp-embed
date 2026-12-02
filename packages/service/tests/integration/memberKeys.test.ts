import { randomBytes } from "node:crypto";
import {
  maxPendingKeys,
  pendingKeyLifetimeSeconds,
} from "@usewisp/embed-protocol/keyApproval";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import {
  approvePendingKey,
  readPendingKey,
  rotateEnrollmentKey,
} from "@usewisp/embed-server/keyApproval";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, createTestOrganization, operatorToken } from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { signedRequestLimits, signerOptions } from "../helpers/keyApproval.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { endUserID, rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

interface RequestedKey {
  keyID: string;
  name: string;
  assistantIDs: string[] | null;
  createdByMember: string | null;
  state: string;
  pendingUntil: string | null;
  key?: string;
}

const isolated = isolatedDatabase("wisp_embed_member_keys");
const clerkOrganizationID = `org_Keys${randomBytes(6).toString("hex")}`;
const insertLock = 4242;
let database: pg.Pool;
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 4 });
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({
    databaseURL: isolated.url,
    memberAuth: memberAuthConfig(issuer.jwksURL),
    channelLimits: signedRequestLimits,
  });
  await link(stack.organization.organizationID, clerkOrganizationID);
  await database.query(
    `CREATE FUNCTION stall_key_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(${insertLock}); RETURN NEW; END $$`,
  );
  await database.query(
    "CREATE TRIGGER stall_key_insert BEFORE INSERT ON api_keys FOR EACH ROW EXECUTE FUNCTION stall_key_insert()",
  );
});

afterEach(async () => {
  await database.query(
    "DELETE FROM api_keys WHERE organization_id = $1 AND pending_until IS NOT NULL",
    [stack.organization.organizationID],
  );
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
  await isolated.drop();
});

async function link(organizationID: string, clerkID: string): Promise<void> {
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${organizationID}/clerk-organization`,
    { operator: operatorToken, body: { clerkOrganizationID: clerkID } },
  );
  expect(linked.status).toBe(204);
}

async function memberRequests(name: string, clerkID = clerkOrganizationID) {
  return call<RequestedKey>(stack.service.url, "POST", "/v1/api-keys", {
    key: await issuer.sign({ o: { id: clerkID } }, { subject: "user_Maker" }),
    origin: consoleOrigin,
    body: { name },
  });
}

function owner(organization: TestOrganization = stack.organization) {
  return signerOptions(
    stack.service.url,
    organization.organizationID,
    organization.enrollmentPrivateKey,
  );
}

async function listed(key = stack.key): Promise<RequestedKey[]> {
  return (
    await call<{ apiKeys: RequestedKey[] }>(
      stack.service.url,
      "GET",
      "/v1/api-keys",
      { key },
    )
  ).body.apiKeys;
}

async function waiting(): Promise<number> {
  const { rows } = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0",
  );
  return rows[0]?.count ?? 0;
}

async function stallInserts(): Promise<pg.PoolClient> {
  const holder = await database.connect();
  await holder.query("SELECT pg_advisory_lock($1)", [insertLock]);
  return holder;
}

async function resume(holder: pg.PoolClient): Promise<void> {
  await holder.query("SELECT pg_advisory_unlock($1)", [insertLock]);
  holder.release();
}

describe("a Member's key request", () => {
  it("creates a pending key with no secret in the answer, the row or the logs, for 24 hours", async () => {
    const before = Date.now();
    const requested = await memberRequests("console-request");
    expect(requested).toMatchObject({
      status: 202,
      body: {
        name: "console-request",
        assistantIDs: null,
        createdByMember: "user_Maker",
        state: "pending",
        lastUsedAt: null,
      },
    });
    expect(requested.body.key).toBeUndefined();
    expect(JSON.stringify(requested.body)).not.toContain("wek_");
    expect(JSON.stringify(stack.logs)).not.toContain("wek_");
    const expiresIn = Date.parse(String(requested.body.pendingUntil)) - before;
    expect(expiresIn).toBeGreaterThan((pendingKeyLifetimeSeconds - 60) * 1000);
    expect(expiresIn).toBeLessThan((pendingKeyLifetimeSeconds + 60) * 1000);
    const { rows } = await database.query<{ verifier: Buffer | null }>(
      "SELECT verifier FROM api_keys WHERE key_id = $1",
      [requested.body.keyID],
    );
    expect(rows).toEqual([{ verifier: null }]);
  });

  it("never authenticates, whatever secret is presented with its key ID", async () => {
    const { keyID } = (await memberRequests("never-active")).body;
    for (const secret of [
      randomBytes(32).toString("base64url"),
      "A".repeat(43),
    ]) {
      const key = `wek_${keyID}_${secret}`;
      expect(
        await call(stack.service.url, "GET", "/v1/assistants", { key }),
      ).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
      expect(
        (
          await call(
            stack.service.url,
            "POST",
            sessionTokenPath(stack.assistant.assistantID),
            { key, body: { endUserID, promptVariables: { plan: "pro" } } },
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await call(stack.service.url, "POST", "/v1/api-keys", {
            key,
            body: { name: "child" },
          })
        ).status,
      ).toBe(401);
    }
  });

  it("is listed to API keys and Members with its state and expiry, beside active keys", async () => {
    const requested = (await memberRequests("listed-request")).body;
    const memberList = await call<{ apiKeys: RequestedKey[] }>(
      stack.service.url,
      "GET",
      "/v1/api-keys",
      { key: await issuer.sign(), origin: consoleOrigin },
    );
    for (const apiKeys of [await listed(), memberList.body.apiKeys]) {
      expect(
        apiKeys.find((entry) => entry.keyID === requested.keyID),
      ).toMatchObject({
        state: "pending",
        pendingUntil: requested.pendingUntil,
        createdByMember: "user_Maker",
      });
      expect(
        apiKeys.find(
          (entry) => entry.keyID === stack.organization.apiKey.keyID,
        ),
      ).toMatchObject({ state: "active", pendingUntil: null });
    }
  });

  it("is hidden, refused to the enrollment key holder and swept once expired", async () => {
    const expired = (await memberRequests("expired-request")).body;
    const fresh = (await memberRequests("fresh-request")).body;
    await database.query(
      "UPDATE api_keys SET pending_until = now() - interval '1 second' WHERE key_id = $1",
      [expired.keyID],
    );
    expect((await listed()).map((entry) => entry.keyID)).not.toContain(
      expired.keyID,
    );
    await expect(readPendingKey(owner(), expired.keyID)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 404, error: "apiKeyNotFound" },
    });
    await expect(
      approvePendingKey(owner(), {
        ...expired,
        createdAt: "",
        pendingUntil: "",
      }),
    ).rejects.toMatchObject({ failure: { httpStatus: 404 } });
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    const { rows } = await database.query<{ key_id: string }>(
      "SELECT key_id FROM api_keys WHERE organization_id = $1 ORDER BY key_id",
      [stack.organization.organizationID],
    );
    const remaining = rows.map((row) => row.key_id);
    expect(remaining).not.toContain(expired.keyID);
    expect(remaining).toEqual(
      expect.arrayContaining([fresh.keyID, stack.organization.apiKey.keyID]),
    );
  });

  it(`admits exactly ${maxPendingKeys} of 25 parallel requests on an Organization with none`, async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Parallel requests",
    );
    const clerkID = `org_Parallel${randomBytes(6).toString("hex")}`;
    await link(organization.organizationID, clerkID);
    const answers = await Promise.all(
      Array.from({ length: 25 }, (_, index) =>
        memberRequests(`parallel-${index}`, clerkID),
      ),
    );
    const statuses = answers.map((answer) => answer.status).sort();
    expect(statuses).toEqual([
      ...Array<number>(maxPendingKeys).fill(202),
      ...Array<number>(25 - maxPendingKeys).fill(409),
    ]);
    expect(
      answers
        .filter((answer) => answer.status === 409)
        .map((answer) => answer.body),
    ).toEqual(Array(25 - maxPendingKeys).fill({ error: "tooManyPendingKeys" }));
    const { rows } = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM api_keys WHERE organization_id = $1 AND pending_until IS NOT NULL",
      [organization.organizationID],
    );
    expect(rows[0]?.count).toBe(maxPendingKeys);
  });

  it(`stops at ${maxPendingKeys} unexpired pending keys, and an expired one frees a place`, async () => {
    const requested: RequestedKey[] = [];
    for (let index = 0; index < maxPendingKeys; index += 1) {
      const answer = await memberRequests(`queued-${index}`);
      expect(answer.status).toBe(202);
      requested.push(answer.body);
    }
    expect(await memberRequests("one-too-many")).toMatchObject({
      status: 409,
      body: { error: "tooManyPendingKeys" },
    });
    expect(
      (
        await call(stack.service.url, "POST", "/v1/api-keys", {
          key: stack.key,
          body: { name: "backend-made" },
        })
      ).status,
    ).toBe(201);
    await database.query(
      "UPDATE api_keys SET pending_until = now() - interval '1 second' WHERE key_id = $1",
      [requested[0]?.keyID],
    );
    expect((await memberRequests("after-expiry")).status).toBe(202);
  });

  it("gives a key created with an approved Member key that Member as creator", async () => {
    const pending = await readPendingKey(
      owner(),
      (await memberRequests("parent")).body.keyID,
    );
    const parent = await approvePendingKey(owner(), pending);
    expect(parent.createdByMember).toBe("user_Maker");
    const child = await call<RequestedKey>(
      stack.service.url,
      "POST",
      "/v1/api-keys",
      { key: parent.key, body: { name: "child" } },
    );
    expect(child).toMatchObject({
      status: 201,
      body: {
        createdByMember: "user_Maker",
        state: "active",
        pendingUntil: null,
      },
    });
    expect(
      (await listed()).find((entry) => entry.keyID === child.body.keyID)
        ?.createdByMember,
    ).toBe("user_Maker");
    for (const keyID of [parent.keyID, child.body.keyID]) {
      expect(
        (
          await call(stack.service.url, "DELETE", `/v1/api-keys/${keyID}`, {
            key: stack.key,
          })
        ).status,
      ).toBe(204);
    }
  });

  it("is deleted by a rotation with revokeAllKeys that waited for the request in progress", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Queued request",
    );
    const clerkID = `org_Queued${randomBytes(6).toString("hex")}`;
    await link(organization.organizationID, clerkID);
    const replacement = generateEnrollmentKeyPair();
    const holder = await stallInserts();
    const request = memberRequests("in-progress", clerkID);
    await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
    const rotation = rotateEnrollmentKey(owner(organization), {
      signer: "enrollment",
      enrollmentPublicKey: replacement.publicKey,
      revokeAllKeys: true,
    });
    await expect.poll(waiting, { timeout: 5_000 }).toBe(2);
    await resume(holder);
    expect((await request).status).toBe(202);
    await rotation;
    const { rows } = await database.query(
      "SELECT key_id FROM api_keys WHERE organization_id = $1",
      [organization.organizationID],
    );
    expect(rows).toEqual([]);
  });
});

describe("revoking around pending keys", () => {
  it("keeps the last active full-access key even beside a pending full-access key, and deletes the pending key", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Last key",
    );
    const clerkID = `org_Last${randomBytes(6).toString("hex")}`;
    await link(organization.organizationID, clerkID);
    const pending = (await memberRequests("pending-full", clerkID)).body;
    expect(pending.assistantIDs).toBeNull();
    const revoke = (keyID: string) =>
      call(stack.service.url, "DELETE", `/v1/api-keys/${keyID}`, {
        key: organization.apiKey.key,
      });
    expect(await revoke(organization.apiKey.keyID)).toMatchObject({
      status: 409,
      body: { error: "lastFullAccessKey" },
    });
    expect((await revoke(pending.keyID)).status).toBe(204);
    expect(
      (await listed(organization.apiKey.key)).map((entry) => entry.keyID),
    ).toEqual([organization.apiKey.keyID]);
  });

  it("lets a Member cancel a pending key, including one that expired", async () => {
    const pending = (await memberRequests("cancelled")).body;
    const expired = (await memberRequests("cancelled-expired")).body;
    await database.query(
      "UPDATE api_keys SET pending_until = now() - interval '1 second' WHERE key_id = $1",
      [expired.keyID],
    );
    for (const keyID of [pending.keyID, expired.keyID]) {
      expect(
        (
          await call(stack.service.url, "DELETE", `/v1/api-keys/${keyID}`, {
            key: await issuer.sign(),
            origin: consoleOrigin,
          })
        ).status,
      ).toBe(204);
    }
    await expect(readPendingKey(owner(), pending.keyID)).rejects.toMatchObject({
      failure: { httpStatus: 404 },
    });
  });
});
