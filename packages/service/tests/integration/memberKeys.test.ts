import { randomBytes } from "node:crypto";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, operatorToken } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { holdOrganizationRow } from "../helpers/rowLock.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const isolated = isolatedDatabase("wisp_embed_member_keys");
const clerkOrganizationID = `org_Keys${randomBytes(6).toString("hex")}`;
const settingPath = "/v1/member-key-creation";
const insertLock = 4242;
let database: pg.Pool;
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 4 });
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({ databaseURL: isolated.url, memberAuth: memberAuthConfig(issuer.jwksURL) });
  const linked = await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`, { operator: operatorToken, body: { clerkOrganizationID } });
  expect(linked.status).toBe(204);
  await database.query(`CREATE FUNCTION stall_key_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(${insertLock}); RETURN NEW; END $$`);
  await database.query("CREATE TRIGGER stall_key_insert BEFORE INSERT ON api_keys FOR EACH ROW EXECUTE FUNCTION stall_key_insert()");
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
  await isolated.drop();
});

async function memberCreates(name: string) {
  return call<{ key: string; keyID: string; createdByMember: string | null }>(stack.service.url, "POST", "/v1/api-keys", { key: await issuer.sign({}, { subject: "user_Maker" }), origin: consoleOrigin, body: { name } });
}

async function setting(body: unknown, key = stack.key) {
  return call(stack.service.url, "PUT", settingPath, { key, body });
}

async function keyIDs(): Promise<string[]> {
  const { rows } = await database.query<{ key_id: string }>("SELECT key_id FROM api_keys WHERE organization_id = $1", [stack.organization.organizationID]);
  return rows.map((row) => row.key_id);
}

async function waiting(): Promise<number> {
  const { rows } = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0");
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

async function enable(): Promise<void> {
  expect((await setting({ enabled: true })).status).toBe(204);
}

describe("Member key creation", () => {
  it("is on for a new Organization before its backend changes anything", async () => {
    const { rows } = await database.query<{ member_key_creation: boolean }>("SELECT member_key_creation FROM organizations WHERE organization_id = $1", [stack.organization.organizationID]);
    expect(rows[0]?.member_key_creation).toBe(true);
    expect(await memberCreates("first-console-key")).toMatchObject({ status: 201, body: { createdByMember: "user_Maker" } });
  });

  it("refuses a Member whose creation waited behind a backend turning it off", async () => {
    await enable();
    const lock = await holdOrganizationRow(database, stack.organization.organizationID);
    const before = await keyIDs();
    let creation: ReturnType<typeof memberCreates> | undefined;
    try {
      await lock.run("UPDATE organizations SET member_key_creation = false WHERE organization_id = $1", [stack.organization.organizationID]);
      creation = memberCreates("raced");
      await expect.poll(() => lock.blocked(), { timeout: 5_000 }).toBeGreaterThan(0);
      await lock.commit();
    } finally {
      await lock.release();
    }
    expect(await creation).toMatchObject({ status: 403, body: { error: "memberKeyCreationDisabled" } });
    expect(await keyIDs()).toEqual(before);
  });

  it("makes a backend turning it off wait for a Member creation in progress", async () => {
    await enable();
    const holder = await stallInserts();
    const creation = memberCreates("in-progress");
    await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
    const off = setting({ enabled: false });
    await expect.poll(waiting, { timeout: 5_000 }).toBe(2);
    await resume(holder);
    expect((await creation).status).toBe(201);
    expect((await off).status).toBe(204);
    expect((await memberCreates("after")).status).toBe(403);
  });

  it("revokes a key a Member was creating when the backend turns it off with revokeOtherKeys", async () => {
    await enable();
    const holder = await stallInserts();
    const creation = memberCreates("in-progress");
    await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
    const off = setting({ enabled: false, revokeOtherKeys: true });
    await expect.poll(waiting, { timeout: 5_000 }).toBe(2);
    await resume(holder);
    const created = await creation;
    expect(created.status).toBe(201);
    expect((await off).status).toBe(204);
    expect(await keyIDs()).toEqual([stack.organization.apiKey.keyID]);
    expect((await call(stack.service.url, "GET", "/v1/assistants", { key: created.body.key })).status).toBe(401);
  });

  it("revokes a key a Member was creating when a rotation with revokeOtherKeys waited for it", async () => {
    await enable();
    const holder = await stallInserts();
    const creation = memberCreates("in-progress");
    await expect.poll(waiting, { timeout: 5_000 }).toBe(1);
    const rotation = call(stack.service.url, "PUT", "/v1/enrollment-public-key", { key: stack.key, body: { enrollmentPublicKey: generateEnrollmentKeyPair().publicKey, revokeOtherKeys: true } });
    await expect.poll(waiting, { timeout: 5_000 }).toBe(2);
    await resume(holder);
    expect((await creation).status).toBe(201);
    expect((await rotation).status).toBe(204);
    expect(await keyIDs()).toEqual([stack.organization.apiKey.keyID]);
  });

  it("closes the path in one call: a Member's key queued behind the close cannot turn creation on again", async () => {
    await enable();
    const memberKey = (await memberCreates("member-full")).body.key;
    const lock = await holdOrganizationRow(database, stack.organization.organizationID);
    let close: ReturnType<typeof setting> | undefined;
    let reopen: ReturnType<typeof setting> | undefined;
    try {
      close = setting({ enabled: false, revokeOtherKeys: true });
      await expect.poll(() => lock.blocked(), { timeout: 5_000 }).toBe(1);
      reopen = setting({ enabled: true }, memberKey);
      await expect.poll(() => lock.blocked(), { timeout: 5_000 }).toBe(2);
      await lock.commit();
    } finally {
      await lock.release();
    }
    expect((await close)?.status).toBe(204);
    expect((await reopen)?.status).toBe(401);
    expect((await memberCreates("after")).status).toBe(403);
  });
});
