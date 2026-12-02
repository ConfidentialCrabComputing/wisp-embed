import { randomBytes, randomUUID } from "node:crypto";
import { enrollmentPath, enrollmentPublicKeyPath } from "@usewisp/embed-protocol/enrollment";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, operatorToken, testDocument } from "../helpers/api.js";
import type { CallOptions } from "../helpers/api.js";
import { signedEnrollment } from "../helpers/enrollment.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { routeInventory } from "../helpers/routes.js";
import { databaseURL, endUserID, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const run = randomBytes(6).toString("hex");
const protectedClerk = `org_Protected${run}`;
const attackerClerk = `org_Attacker${run}`;
const marker = "History-Marker-4c9e";
const attackerPair = generateEnrollmentKeyPair();
const mintRoute = "POST /v1/assistants/:assistantID/session-tokens";
const memberKeyCreationPath = "/v1/member-key-creation";
const sensitiveRoutes = [mintRoute, "POST /v1/api-keys", `PUT ${memberKeyCreationPath}`, `PUT ${enrollmentPublicKeyPath}`, `POST ${enrollmentPath}`];
let issuer: MemberIssuer;
let stack: Stack;
let linkedClerk = protectedClerk;
let conversationID: string;
let endUserToken: string;

beforeAll(async () => {
  issuer = await startMemberIssuer(protectedClerk);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL) });
  const linked = await call(stack.service.url, "PUT", `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`, { operator: operatorToken, body: { clerkOrganizationID: protectedClerk } });
  expect(linked.status).toBe(204);
  expect((await call(stack.service.url, "PUT", memberKeyCreationPath, { key: stack.key, body: { enabled: false } })).status).toBe(204);
  expect(await stack.conversation.sendMessage(marker)).toMatchObject({ status: "completed" });
  conversationID = stack.conversation.conversationID;
  endUserToken = await stack.token();
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

async function asMember(): Promise<CallOptions> {
  return { key: await issuer.sign({ o: { id: linkedClerk } }), origin: consoleOrigin };
}

async function asOperator(): Promise<CallOptions> {
  return { operator: operatorToken };
}

async function asMemberAndOperator(): Promise<CallOptions> {
  return { ...(await asMember()), operator: operatorToken };
}

function requestOf(route: string): { method: string; path: string; body: unknown } {
  const [method = "", template = ""] = route.split(" ");
  const path = template
    .replace(":assistantID", stack.assistant.assistantID)
    .replace(":conversationID", conversationID)
    .replace(":keyID", stack.organization.apiKey.keyID)
    .replace(":organizationID", stack.organization.organizationID)
    .replace(":fileID", randomUUID())
    .replace(":sequence", "1")
    .replace(":position", "0");
  const bodies: Record<string, unknown> = {
    "POST /v1/operator/organizations": { name: "Operator-made", monthlyTokenLimit: 1, enrollmentPublicKey: attackerPair.publicKey },
    "PUT /v1/operator/organizations/:organizationID/monthly-token-limit": { monthlyTokenLimit: 1_000_000_000 },
    "PUT /v1/operator/organizations/:organizationID/clerk-organization": { clerkOrganizationID: attackerClerk },
    "POST /v1/assistants": testDocument({ name: "attacker-made" }),
    "PUT /v1/assistants/:assistantID": testDocument(),
    "POST /v1/api-keys": { name: "attacker-made" },
    "PUT /v1/member-key-creation": { enabled: true },
    [mintRoute]: { endUserID, promptVariables: { plan: "pro" } },
    "POST /v1/assistants/:assistantID/end-user-conversations/search": { endUserID },
    "POST /v1/assistants/:assistantID/end-user-conversations/delete": { endUserID },
    "POST /v1/enrollments": signedEnrollment(attackerPair.privateKey, { organizationID: stack.organization.organizationID }),
    "PUT /v1/enrollment-public-key": { enrollmentPublicKey: attackerPair.publicKey },
  };
  if (method === "GET" || method === "DELETE") {
    return { method, path, body: undefined };
  }
  return { method, path, body: bodies[route] ?? {} };
}

async function walk(routes: string[], credential: () => Promise<CallOptions>): Promise<string[]> {
  const reached: string[] = [];
  for (const route of routes) {
    const { method, path, body } = requestOf(route);
    const response = await call(stack.service.url, method, path, { ...(await credential()), body });
    const text = JSON.stringify(response.body ?? null);
    for (const secret of [marker, "wek_", "wst_", "PRIVATE KEY"]) {
      expect(text, `${route} answered ${secret}`).not.toContain(secret);
    }
    if (response.status !== 401 && response.status !== 403) {
      reached.push(route);
    }
  }
  return reached;
}

async function keyState(): Promise<{ keyIDs: string[]; enrollment: unknown }> {
  const { organizationID } = stack.organization;
  const keys = await database.query<{ keyID: string }>('SELECT key_id AS "keyID" FROM api_keys WHERE organization_id = $1 ORDER BY key_id', [organizationID]);
  const enrollment = await database.query("SELECT enrollment_public_key, enrollment_binding FROM organizations WHERE organization_id = $1", [organizationID]);
  return { keyIDs: keys.rows.map((row) => row.keyID), enrollment: enrollment.rows[0] };
}

const memberRoutes = [
  "POST /v1/assistants",
  "GET /v1/assistants",
  "GET /v1/assistants/:assistantID",
  "PUT /v1/assistants/:assistantID",
  "GET /v1/api-keys",
  "GET /v1/models",
  "GET /v1/usage",
  "PUT /v1/assistants/:assistantID/knowledge-base/files/:fileID",
  "GET /v1/assistants/:assistantID/knowledge-base",
];
const operatorRoutes = ["GET /v1/operator/organizations", "POST /v1/operator/organizations", "PUT /v1/operator/organizations/:organizationID/monthly-token-limit", "PUT /v1/operator/organizations/:organizationID/clerk-organization", "GET /v1/operator/usage"];

describe("credential paths to an Organization whose backend turned Member key creation off", () => {
  it("give a Member, the operator, or both, no minting credential, key or stored history on any route", async () => {
    const routes = await routeInventory();
    expect(routes).toEqual(expect.arrayContaining(sensitiveRoutes));
    const before = await keyState();
    const reads = routes.filter((route) => !route.startsWith("DELETE "));
    const deletions = routes.filter((route) => route.startsWith("DELETE "));
    expect(await walk(reads, asMember)).toEqual(memberRoutes);
    expect(await walk(reads, asOperator)).toEqual(operatorRoutes);
    linkedClerk = attackerClerk;
    expect(await walk(reads, asMemberAndOperator)).toEqual([...operatorRoutes, ...memberRoutes].sort((left, right) => reads.indexOf(left) - reads.indexOf(right)));
    const history = await call(stack.service.url, "GET", `/v1/assistants/${stack.assistant.assistantID}/conversations/${conversationID}`, { key: endUserToken });
    expect(JSON.stringify(history.body)).toContain(marker);
    for (const credential of [asMember, asOperator, asMemberAndOperator]) {
      for (const route of await walk(deletions, credential)) {
        expect(sensitiveRoutes).not.toContain(route);
      }
    }
    const after = await keyState();
    expect(after.enrollment).toEqual(before.enrollment);
    expect(before.keyIDs).toEqual(expect.arrayContaining(after.keyIDs));
  });

  it("answer minting, key creation, key rotation and enrollment with the exact outcome for each credential", async () => {
    linkedClerk = attackerClerk;
    const replacement = generateEnrollmentKeyPair();
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key);
    const restrictedKey = (await createTestKey(stack.service.url, stack.key, { name: "restricted", assistantIDs: [assistantID] })).key;
    const requests: [string, string, unknown][] = [
      ["mint", sessionTokenPath(assistantID), { endUserID, promptVariables: { plan: "pro" } }],
      ["createKey", "/v1/api-keys", { name: "matrix" }],
      ["rotate", enrollmentPublicKeyPath, { enrollmentPublicKey: replacement.publicKey }],
      ["enroll", enrollmentPath, undefined],
    ];
    const credentials: [string, () => Promise<CallOptions>][] = [
      ["member", asMember],
      ["operator", asOperator],
      ["memberAndOperator", asMemberAndOperator],
      ["endUser", async () => ({ key: endUserToken })],
      ["restricted", async () => ({ key: restrictedKey })],
      ["full", async () => ({ key: stack.key })],
    ];
    const outcomes: Record<string, number[]> = {};
    for (const [name, credential] of credentials) {
      outcomes[name] = [];
      for (const [label, path, body] of requests) {
        let method = "POST";
        if (label === "rotate") {
          method = "PUT";
        }
        const response = await call(stack.service.url, method, path, { ...(await credential()), body: body ?? signedEnrollment(attackerPair.privateKey, { organizationID: stack.organization.organizationID }) });
        outcomes[name].push(response.status);
      }
    }
    expect(outcomes).toEqual({
      member: [403, 403, 403, 401],
      operator: [401, 401, 401, 401],
      memberAndOperator: [403, 403, 403, 401],
      endUser: [401, 401, 401, 401],
      restricted: [201, 403, 403, 401],
      full: [201, 201, 204, 401],
    });
    expect((await call(stack.service.url, "POST", enrollmentPath, { body: signedEnrollment(replacement.privateKey, { organizationID: stack.organization.organizationID }) })).status).toBe(201);
  });

  it("give no minting credential to any Member token a Clerk administrator, the vendor or Console JavaScript can obtain", async () => {
    const tokens = [
      await issuer.sign({ o: { id: linkedClerk, rol: "admin", per: "org:sys_memberships:manage,org:sys_profile:manage" } }),
      await issuer.sign({ o: { id: linkedClerk } }, { subject: "user_just_invited" }),
      await issuer.sign({ o: undefined, org_id: linkedClerk, org_role: "org:admin" }),
    ];
    for (const key of tokens) {
      const options = { key, origin: consoleOrigin };
      expect((await call(stack.service.url, "GET", "/v1/assistants", options)).status).toBe(200);
      expect((await call(stack.service.url, "POST", sessionTokenPath(randomUUID()), { ...options, body: { endUserID } })).status).toBe(403);
      expect((await call(stack.service.url, "POST", "/v1/api-keys", { ...options, body: { name: "member-made" } })).status).toBe(403);
      expect((await call(stack.service.url, "PUT", enrollmentPublicKeyPath, { ...options, body: { enrollmentPublicKey: attackerPair.publicKey } })).status).toBe(403);
    }
    const impersonation = await issuer.sign({ o: { id: linkedClerk }, act: { sub: "user_support" } });
    expect((await call(stack.service.url, "GET", "/v1/assistants", { key: impersonation, origin: consoleOrigin })).status).toBe(401);
  });

  it("give a party without the secret nothing from a restored api_keys row", async () => {
    const spare = await createTestKey(stack.service.url, stack.key, { name: "spare" });
    const { rows } = await database.query<{ name: Buffer; verifier: Buffer }>("SELECT name, verifier FROM api_keys WHERE key_id = $1", [spare.keyID]);
    const [row] = rows;
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${spare.keyID}`, { key: stack.key })).status).toBe(204);
    await database.query("INSERT INTO api_keys (key_id, organization_id, name, assistant_ids, verifier) VALUES ($1, $2, $3, NULL, $4)", [spare.keyID, stack.organization.organizationID, row?.name, row?.verifier]);
    for (const secret of [randomBytes(32).toString("base64url"), row?.verifier.toString("base64url").slice(0, 43) ?? ""]) {
      expect((await call(stack.service.url, "GET", "/v1/assistants", { key: `wek_${spare.keyID}_${secret}` })).status).toBe(401);
    }
    expect((await call(stack.service.url, "GET", "/v1/assistants", { key: spare.key })).status).toBe(200);
  });
});

describe("Member key creation", () => {
  it("gives a Member a key, marked with the Member, only while the backend allows it", async () => {
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key);
    const restrictedKey = (await createTestKey(stack.service.url, stack.key, { name: "restricted", assistantIDs: [assistantID] })).key;
    const toggles = [
      await call(stack.service.url, "PUT", memberKeyCreationPath, { ...(await asMember()), body: { enabled: true } }),
      await call(stack.service.url, "PUT", memberKeyCreationPath, { key: restrictedKey, body: { enabled: true } }),
      await call(stack.service.url, "PUT", memberKeyCreationPath, { ...(await asOperator()), body: { enabled: true } }),
      await call(stack.service.url, "PUT", memberKeyCreationPath, { key: stack.key, body: { enabled: "yes" } }),
    ];
    expect(toggles.map((answer) => answer.status)).toEqual([403, 403, 401, 400]);
    expect((await call(stack.service.url, "PUT", memberKeyCreationPath, { key: stack.key, body: { enabled: true } })).status).toBe(204);
    const created = await call<{ key: string; keyID: string; createdByMember: string | null }>(stack.service.url, "POST", "/v1/api-keys", { key: await issuer.sign({ o: { id: linkedClerk } }, { subject: "user_KeyMaker" }), origin: consoleOrigin, body: { name: "console-made" } });
    expect(created.status).toBe(201);
    expect(created.body.createdByMember).toBe("user_KeyMaker");
    expect((await call(stack.service.url, "POST", sessionTokenPath(assistantID), { key: created.body.key, body: { endUserID, promptVariables: { plan: "pro" } } })).status).toBe(201);
    const listed = await call<{ apiKeys: { keyID: string; createdByMember: string | null }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: stack.key });
    expect(listed.body.apiKeys.find((key) => key.keyID === created.body.keyID)?.createdByMember).toBe("user_KeyMaker");
    expect(listed.body.apiKeys.find((key) => key.keyID === stack.organization.apiKey.keyID)?.createdByMember).toBeNull();
    const { rows } = await database.query<{ created_by_member: Buffer }>("SELECT created_by_member FROM api_keys WHERE key_id = $1", [created.body.keyID]);
    expect(rows[0]?.created_by_member.toString("latin1")).not.toContain("user_KeyMaker");
    expect((await call(stack.service.url, "PUT", memberKeyCreationPath, { key: stack.key, body: { enabled: false } })).status).toBe(204);
    expect(await call(stack.service.url, "POST", "/v1/api-keys", { ...(await asMember()), body: { name: "refused" } })).toMatchObject({ status: 403, body: { error: "memberKeyCreationDisabled" } });
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${created.body.keyID}`, { key: stack.key })).status).toBe(204);
  });

  it("binds a key's sealed creator to that key and to its purpose", async () => {
    expect((await call(stack.service.url, "PUT", memberKeyCreationPath, { key: stack.key, body: { enabled: true } })).status).toBe(204);
    const made = await call<{ keyID: string }>(stack.service.url, "POST", "/v1/api-keys", { key: await issuer.sign({ o: { id: linkedClerk } }, { subject: "user_Copied" }), origin: consoleOrigin, body: { name: "member-made" } });
    expect(made.status).toBe(201);
    const backendKeyID = stack.organization.apiKey.keyID;
    const listing = async () => call(stack.service.url, "GET", "/v1/api-keys", { key: stack.key });
    try {
      await database.query("UPDATE api_keys SET created_by_member = (SELECT created_by_member FROM api_keys WHERE key_id = $1) WHERE key_id = $2", [made.body.keyID, backendKeyID]);
      expect(await listing()).toMatchObject({ status: 500, body: { error: "storedDataIntegrity" } });
      await database.query("UPDATE api_keys SET created_by_member = NULL WHERE key_id = $1", [backendKeyID]);
      await database.query("UPDATE api_keys SET created_by_member = name WHERE key_id = $1", [made.body.keyID]);
      expect(await listing()).toMatchObject({ status: 500, body: { error: "storedDataIntegrity" } });
    } finally {
      await database.query("UPDATE api_keys SET created_by_member = NULL WHERE key_id = $1", [backendKeyID]);
      await database.query("DELETE FROM api_keys WHERE key_id = $1", [made.body.keyID]);
    }
    expect((await listing()).status).toBe(200);
  });
});
