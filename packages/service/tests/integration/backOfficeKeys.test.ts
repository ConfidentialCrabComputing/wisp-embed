import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { backOfficeKeyMessage, backOfficeKeyPath, backOfficeKeysPath, backOfficeSessionTokenPath, readStaffPass, writeStaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import type { BackOfficeKey, StaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import { conversationsPath } from "@usewisp/embed-protocol/conversation";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, createTestOrganization, publicDocument, testDocument } from "../helpers/api.js";
import type { TestAssistant, TestOrganization } from "../helpers/api.js";
import { exchange, openChannel } from "../helpers/fakeEnclave.js";
import { signedFields, signedRequestLimits, signedRotation } from "../helpers/keyApproval.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const shop = "https://shop.example";
let stack: Stack;
let other: TestOrganization;
let assistant: TestAssistant;

beforeAll(async () => {
  stack = await startStack({ channelLimits: signedRequestLimits });
  other = await createTestOrganization(stack.service.url, "Other");
  assistant = await createTestAssistant(stack.service.url, stack.key, testDocument({ allowedOrigins: [shop], prompt: { template: "Help the staff.", variables: [] } }));
});

afterAll(() => stack.close());

function backOffice() {
  const pair = generateKeyPairSync("ed25519");
  return { publicKey: String(pair.publicKey.export({ format: "jwk" }).x), sign: (message: Uint8Array) => sign(null, message, pair.privateKey) };
}

type Named = { assistantID: string; name: string; publicKey: string };

function registration(organization: { organizationID: string; enrollmentPrivateKey: string }, key: Named, signed: Named = key): Record<string, unknown> {
  const fields = signedFields(organization.enrollmentPrivateKey, organization, (organizationID, requestID, timestamp) => backOfficeKeyMessage(organizationID, requestID, timestamp, signed));
  return { ...fields, ...key };
}

const register = (body: Record<string, unknown>) => call<BackOfficeKey & { error?: string }>(stack.service.url, "POST", backOfficeKeysPath, { body });

async function registered(assistantID = assistant.assistantID) {
  const office = backOffice();
  const answer = await register(registration(stack.organization, { assistantID, name: "Shop", publicKey: office.publicKey }));
  expect(answer.status).toBe(201);
  return { ...office, keyID: answer.body.keyID };
}

function passOf(keyID: string, changes: Partial<StaffPass> = {}): StaffPass {
  const now = Math.floor(Date.now() / 1000);
  return { v: 1, passID: randomBytes(32).toString("base64url"), keyID, assistantID: assistant.assistantID, endUserID: "staff-maud", issuedAt: now, expiresAt: now + 60, ...changes };
}

async function send(path: string, method: string, headers: Record<string, string>, origin?: string, body?: unknown) {
  const channel = await openChannel(stack.service.url);
  let bytes: Uint8Array | undefined;
  if (body !== undefined) {
    bytes = new TextEncoder().encode(JSON.stringify(body));
  }
  const reply = await exchange(channel, 1, { method, path, headers: { "content-type": "application/json", ...headers } }, bytes, { origin });
  return { status: reply.head.status, body: JSON.parse(reply.text || "{}") as Record<string, unknown> };
}

const trade = (pass: string, origin: string | null = shop, assistantID = assistant.assistantID) => send(backOfficeSessionTokenPath(assistantID), "POST", {}, origin ?? undefined, { pass });

it("trades a signed Staff Pass for a Session Token of that staff member", async () => {
  const office = await registered();
  const minted = await trade(await writeStaffPass(passOf(office.keyID), office.sign));
  expect(minted.status).toBe(201);
  const bearer = { authorization: `Bearer ${String(minted.body.token)}` };
  expect((await send(conversationsPath(assistant.assistantID), "GET", bearer, shop)).status).toBe(200);
  expect((await send(conversationsPath(assistant.assistantID), "GET", bearer, "https://elsewhere.example")).status).toBe(403);
  const listed = await call<{ backOfficeKeys: BackOfficeKey[] }>(stack.service.url, "GET", backOfficeKeysPath, { key: stack.key });
  expect(listed.body.backOfficeKeys.find((key) => key.keyID === office.keyID)).toMatchObject({ name: "Shop", publicKey: office.publicKey, lastUsedAt: expect.any(String) as string });
});

it("refuses a pass that is forged, altered, late, too long or for another Assistant", async () => {
  const office = await registered();
  const second = await createTestAssistant(stack.service.url, stack.key, testDocument({ allowedOrigins: [shop], prompt: { template: "Other.", variables: [] } }));
  const good = await writeStaffPass(passOf(office.keyID), office.sign);
  const [payload = "", signature = ""] = good.slice(4).split(".");
  const altered = Buffer.from(JSON.stringify(passOf(office.keyID, { endUserID: "staff-boss" }))).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const passes = [
    await writeStaffPass(passOf(office.keyID), backOffice().sign),
    `wsp_${altered}.${signature}`,
    `wsp_${payload}`,
    await writeStaffPass(passOf(office.keyID, { issuedAt: now - 130, expiresAt: now - 20 }), office.sign),
    await writeStaffPass(passOf(office.keyID, { issuedAt: now + 200, expiresAt: now + 260 }), office.sign),
    await writeStaffPass(passOf(crypto.randomUUID()), office.sign),
  ];
  for (const pass of passes) {
    expect(await trade(pass)).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
  }
  expect((await trade(good, shop, second.assistantID)).status).toBe(401);
  expect((await trade(await writeStaffPass(passOf(office.keyID, { assistantID: second.assistantID }), office.sign), shop, second.assistantID)).status).toBe(401);
  expect(await trade(good, "https://elsewhere.example")).toMatchObject({ status: 403, body: { error: "originNotAllowed" } });
  await expect(writeStaffPass(passOf(office.keyID, { expiresAt: now + 500 }), office.sign)).rejects.toThrow();
  expect(readStaffPass(good)?.pass.endUserID).toBe("staff-maud");
  expect(readStaffPass(`wsp_${Buffer.from("no json").toString("base64url")}.${signature}`)).toBeUndefined();
});

it("registers a key only with the approval of its own Organization, over exactly what was signed", async () => {
  const office = backOffice();
  const key = { assistantID: assistant.assistantID, name: "Shop", publicKey: office.publicKey };
  expect((await register(registration(stack.organization, { ...key, name: "Changed" }, key))).status).toBe(401);
  expect((await register(registration(other, key))).status).toBe(404);
  expect((await call(stack.service.url, "POST", backOfficeKeysPath, { key: stack.key, body: key })).status).toBe(400);
  const open = await createTestAssistant(stack.service.url, stack.key, publicDocument());
  expect(await register(registration(stack.organization, { ...key, assistantID: open.assistantID }))).toMatchObject({ status: 409, body: { error: "noBackendAssistant" } });
  expect((await register(registration(stack.organization, { ...key, publicKey: Buffer.alloc(32).toString("base64url") }))).status).toBe(400);
  const approval = registration(stack.organization, key);
  expect((await register(approval)).status).toBe(201);
  expect(await register(approval)).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
  expect(await register(registration(stack.organization, key))).toMatchObject({ status: 409, body: { error: "backOfficeKeyInUse" } });
  const elsewhere = await createTestAssistant(stack.service.url, other.apiKey.key, testDocument({ allowedOrigins: [shop], prompt: { template: "Help.", variables: [] } }));
  expect((await register(registration(other, { ...key, assistantID: elsewhere.assistantID }))).status).toBe(201);
});

it("trades each pass once, only from a page, and lets a revocation win over a mint", async () => {
  const office = await registered();
  const pass = await writeStaffPass(passOf(office.keyID), office.sign);
  expect(await trade(pass, null)).toMatchObject({ status: 403, body: { error: "originNotAllowed" } });
  const [first, second] = await Promise.all([trade(pass), trade(pass)]);
  expect([first.status, second.status].sort()).toEqual([201, 401]);
  const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
  const holder = await database.connect();
  await holder.query("BEGIN");
  await holder.query("DELETE FROM back_office_keys WHERE key_id = $1", [office.keyID]);
  const waiting = trade(await writeStaffPass(passOf(office.keyID), office.sign));
  await new Promise((resolve) => setTimeout(resolve, 200));
  await holder.query("COMMIT");
  holder.release();
  await database.end();
  expect((await waiting).status).toBe(401);
});

it("never waits in a circle with a rotation that revokes every key", async () => {
  const organization = await createTestOrganization(stack.service.url, "Rotating");
  const staffed = await createTestAssistant(stack.service.url, organization.apiKey.key, testDocument({ allowedOrigins: [shop], prompt: { template: "Help.", variables: [] } }));
  const office = backOffice();
  const { body } = await register(registration(organization, { assistantID: staffed.assistantID, name: "Shop", publicKey: office.publicKey }));
  const passes = await Promise.all(Array.from({ length: 6 }, () => writeStaffPass(passOf(body.keyID, { assistantID: staffed.assistantID }), office.sign)));
  const next = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" }).x;
  const rotation = signedRotation(organization.enrollmentPrivateKey, organization, { signer: "enrollment", enrollmentPublicKey: String(next), revokeAllKeys: true });
  const [rotated, ...traded] = await Promise.all([call(stack.service.url, "POST", enrollmentRotationPath, { body: rotation }), ...passes.map((pass) => trade(pass, shop, staffed.assistantID))]);
  expect(rotated.status).toBe(204);
  expect(traded.every((answer) => [201, 401].includes(answer.status))).toBe(true);
  expect((await trade(await writeStaffPass(passOf(body.keyID, { assistantID: staffed.assistantID }), office.sign), shop, staffed.assistantID)).status).toBe(401);
});

it("refuses a key for an Assistant whose Prompt Variables no pass can carry", async () => {
  const personal = await createTestAssistant(stack.service.url, stack.key, testDocument());
  expect(await register(registration(stack.organization, { assistantID: personal.assistantID, name: "Shop", publicKey: backOffice().publicKey }))).toMatchObject({ status: 409, body: { error: "promptVariablesDeclared" } });
});

it("keeps Back-Office Keys out of the reach of a restricted API key", async () => {
  const office = await registered();
  const restricted = await createTestKey(stack.service.url, stack.key, { name: "Shop only", assistantIDs: [assistant.assistantID] });
  expect((await call(stack.service.url, "GET", backOfficeKeysPath, { key: restricted.key })).status).toBe(403);
  expect((await call(stack.service.url, "DELETE", backOfficeKeyPath(office.keyID), { key: restricted.key })).status).toBe(403);
});

it("stops a revoked key and a key written straight into the database", async () => {
  const office = await registered();
  const pass = () => writeStaffPass(passOf(office.keyID), office.sign);
  expect((await call(stack.service.url, "DELETE", backOfficeKeyPath(office.keyID), { key: other.apiKey.key })).status).toBe(404);
  const database = new pg.Pool({ connectionString: databaseURL, max: 1 });
  const intruder = backOffice();
  await database.query("UPDATE back_office_keys SET public_key = $2 WHERE key_id = $1", [office.keyID, Buffer.from(intruder.publicKey, "base64url")]);
  await database.end();
  expect((await trade(await writeStaffPass(passOf(office.keyID), intruder.sign))).status).toBe(401);
  expect((await call(stack.service.url, "DELETE", backOfficeKeyPath(office.keyID), { key: stack.key })).status).toBe(204);
  expect((await trade(await pass())).status).toBe(401);
  const next = await registered();
  expect((await trade(await writeStaffPass(passOf(next.keyID), next.sign))).status).toBe(201);
});

it("signs the same bytes as the PHP extension", async () => {
  const privateKey = createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: "nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A", x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" }, format: "jwk" });
  const pass = await writeStaffPass({ v: 1, passID: Buffer.alloc(32, 7).toString("base64url"), keyID: "0f8fad5b-d9cb-469f-a165-70867728950e", assistantID: "7c9e6679-7425-40de-944b-e07fc1f90ae7", endUserID: "staff-1", issuedAt: 1_800_000_000, expiresAt: 1_800_000_060 }, (message) => sign(null, message, privateKey));
  expect(pass).toMatchInlineSnapshot(`"wsp_eyJ2IjoxLCJwYXNzSUQiOiJCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjSEJ3Y0hCd2NIQndjIiwia2V5SUQiOiIwZjhmYWQ1Yi1kOWNiLTQ2OWYtYTE2NS03MDg2NzcyODk1MGUiLCJhc3Npc3RhbnRJRCI6IjdjOWU2Njc5LTc0MjUtNDBkZS05NDRiLWUwN2ZjMWY5MGFlNyIsImVuZFVzZXJJRCI6InN0YWZmLTEiLCJpc3N1ZWRBdCI6MTgwMDAwMDAwMCwiZXhwaXJlc0F0IjoxODAwMDAwMDYwfQ.GTHtxhKgpZkgDK8TyPVKWPd0AMc7vE0eDai-ZAqHPG2StTWbOgo4IFNkszeoVUgBOm38RZTLBHmuEcm5a7GtBQ"`);
});
