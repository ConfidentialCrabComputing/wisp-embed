import { createPrivateKey, randomBytes, randomUUID, sign } from "node:crypto";
import { enrollmentPath, enrollmentPublicKeyPath } from "@usewisp/embed-protocol/enrollment";
import { enrollmentRotationPath, keyDecisionPath, pendingKeyReadPath } from "@usewisp/embed-protocol/keyApproval";
import { consoleLinkPath, memberDecisionPath, organizationRequestPath } from "@usewisp/embed-protocol/onboarding";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { approvePendingKey, readPendingKey } from "@usewisp/embed-server/keyApproval";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, operatorToken, testDocument } from "../helpers/api.js";
import { linkTestConsole, requestedValues, requestKeys, signedConsoleLink, signedMemberDecision, signedOrganizationRequest } from "../helpers/onboarding.js";
import type { CallOptions } from "../helpers/api.js";
import { signedEnrollment } from "../helpers/enrollment.js";
import { signedDecision, signedRead, signedRequestLimits, signedRotation, signerOptions, signedFields } from "../helpers/keyApproval.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { routeInventory } from "../helpers/routes.js";
import { databaseURL, endUserID, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { passkeyListMessage, passkeyListPath, passkeyRemovalMessage, passkeyRemovalPath, passkeysPath } from "@usewisp/embed-protocol/passkeys";
import { backOfficeKeyMessage, backOfficeKeysPath, writeStaffPass } from "@usewisp/embed-protocol/backOfficeKey";
import { activationMessage, activationPath, keyTakeoverMessage, keyTakeoverPath } from "@usewisp/embed-protocol/selfService";
import { passkeySigned, signedRegistration } from "../helpers/passkeys.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
const run = randomBytes(6).toString("hex");
const protectedClerk = `org_Protected${run}`;
const attackerClerk = `org_Attacker${run}`;
const marker = "History-Marker-4c9e";
const attackerPair = generateEnrollmentKeyPair();
const mintRoute = "POST /v1/assistants/:assistantID/session-tokens";
const staffTokenRoute = "POST /v1/assistants/:assistantID/back-office-session-tokens";
const sensitiveRoutes = [`POST ${activationPath}`, `POST ${keyTakeoverPath}`, mintRoute, staffTokenRoute, `POST ${backOfficeKeysPath}`, "POST /v1/api-keys", `POST ${enrollmentPath}`, `POST ${pendingKeyReadPath}`, `POST ${keyDecisionPath}`, `POST ${enrollmentRotationPath}`, `POST ${organizationRequestPath}`, `POST ${consoleLinkPath}`, `POST ${memberDecisionPath}`, `POST ${passkeysPath}`, `POST ${passkeyRemovalPath}`, `POST ${passkeyListPath}`];
let issuer: MemberIssuer;
let stack: Stack;
let conversationID: string;
let endUserToken: string;
let attackerPass: string;

beforeAll(async () => {
  issuer = await startMemberIssuer(protectedClerk);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL), selfServiceMonthlyTokens: 1_000, channelLimits: signedRequestLimits });
  await linkTestConsole(stack.service.url, stack.organization, protectedClerk, ["user_member", "user_KeyMaker", "user_Copied"]);
  expect(await stack.conversation.sendMessage(marker)).toMatchObject({ status: "completed" });
  conversationID = stack.conversation.conversationID;
  endUserToken = await stack.token();
  const issuedAt = Math.floor(Date.now() / 1000);
  attackerPass = await writeStaffPass({ v: 1, passID: randomBytes(32).toString("base64url"), keyID: randomUUID(), assistantID: stack.assistant.assistantID, endUserID, issuedAt, expiresAt: issuedAt + 60 }, (message) => sign(null, message, createPrivateKey(attackerPair.privateKey)));
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

async function asMember(): Promise<CallOptions> {
  return { key: await issuer.sign({ o: { id: protectedClerk } }), origin: consoleOrigin };
}

async function asOperator(): Promise<CallOptions> {
  return { operator: operatorToken };
}

async function asMemberAndOperator(): Promise<CallOptions> {
  return { ...(await asMember()), operator: operatorToken };
}

function attackerSigned(): Record<string, Record<string, unknown>> {
  const as = { organizationID: stack.organization.organizationID };
  const { keyID } = stack.organization.apiKey;
  const start = { clerkOrganizationID: protectedClerk, memberUserID: "user_member" };
  const taken = { enrollmentPublicKey: attackerPair.publicKey, recoveryPublicKey: requestKeys().recovery.publicKey };
  const office = { assistantID: stack.assistant.assistantID, name: "Attacker", publicKey: attackerPair.publicKey };
  return {
    [`POST ${enrollmentPath}`]: signedEnrollment(attackerPair.privateKey, as),
    [`POST ${pendingKeyReadPath}`]: signedRead(attackerPair.privateKey, as, keyID),
    [`POST ${keyDecisionPath}`]: signedDecision(attackerPair.privateKey, as, { keyID, decision: "approve", name: stack.organization.apiKey.name, assistantIDs: null }),
    [`POST ${enrollmentRotationPath}`]: signedRotation(attackerPair.privateKey, as, { signer: "recovery", enrollmentPublicKey: attackerPair.publicKey, recoveryPublicKey: attackerPair.publicKey, revokeAllKeys: true }),
    [`POST ${organizationRequestPath}`]: signedOrganizationRequest(attackerPair.privateKey, requestedValues(requestKeys(), "Attacker")),
    [`POST ${consoleLinkPath}`]: signedConsoleLink(attackerPair.privateKey, as, { clerkOrganizationID: attackerClerk, memberUserID: "user_attacker" }),
    [`POST ${memberDecisionPath}`]: signedMemberDecision(attackerPair.privateKey, as, { memberUserID: "user_attacker", decision: "approve" }),
    [`POST ${passkeysPath}`]: signedRegistration(attackerPair.privateKey, createSoftAuthenticator(), as.organizationID),
    [`POST ${passkeyRemovalPath}`]: { ...signedFields(attackerPair.privateKey, as, (organizationID, requestID, timestamp) => passkeyRemovalMessage(organizationID, requestID, timestamp, "A".repeat(22))), credentialID: "A".repeat(22) },
    [`POST ${passkeyListPath}`]: signedFields(attackerPair.privateKey, as, passkeyListMessage),
    [`POST ${backOfficeKeysPath}`]: { ...signedFields(attackerPair.privateKey, as, (organizationID, requestID, timestamp) => backOfficeKeyMessage(organizationID, requestID, timestamp, office)), ...office },
    [`POST ${activationPath}`]: { ...signedFields(attackerPair.privateKey, as, (organizationID, requestID, timestamp) => activationMessage(organizationID, requestID, timestamp, start)), ...start },
    [`POST ${keyTakeoverPath}`]: { ...passkeySigned(createSoftAuthenticator(), as, (organizationID, requestID, timestamp) => keyTakeoverMessage(organizationID, requestID, timestamp, taken)), ...taken },
    [staffTokenRoute]: { pass: attackerPass },
  };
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
    "POST /v1/operator/organizations/:organizationID/approval": { monthlyTokenLimit: 1_000_000_000 },
    "POST /v1/assistants": testDocument({ name: "attacker-made" }),
    "PUT /v1/assistants/:assistantID": testDocument(),
    "POST /v1/api-keys": { name: "attacker-made" },
    [mintRoute]: { endUserID, promptVariables: { plan: "pro" } },
    "POST /v1/assistants/:assistantID/end-user-conversations/search": { endUserID },
    "POST /v1/assistants/:assistantID/end-user-conversations/delete": { endUserID },
    ...attackerSigned(),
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
  const keys = await database.query<{ keyID: string }>('SELECT key_id AS "keyID" FROM api_keys WHERE organization_id = $1 AND verifier IS NOT NULL ORDER BY key_id', [organizationID]);
  const enrollment = await database.query("SELECT enrollment_public_key, enrollment_binding, recovery_public_key, recovery_binding FROM organizations WHERE organization_id = $1", [organizationID]);
  return { keyIDs: keys.rows.map((row) => row.keyID), enrollment: enrollment.rows[0] };
}

const publicRoute = "GET /v1/self-service";
const memberRoutes = [
  "POST /v1/assistants",
  "POST /v1/assistants/check",
  "GET /v1/assistants",
  "GET /v1/assistants/:assistantID",
  "PUT /v1/assistants/:assistantID",
  "PUT /v1/assistants/:assistantID/public-access",
  "POST /v1/api-keys",
  "GET /v1/api-keys",
  "GET /v1/passkeys",
  publicRoute,
  "POST /v1/limit-requests",
  "GET /v1/models",
  "GET /v1/back-office-keys",
  "GET /v1/house-style",
  "PUT /v1/house-style",
  "POST /v1/copilot/session-tokens",
  "GET /v1/usage",
  "GET /v1/usage/report",
  "GET /v1/usage-groups/policy",
  "PUT /v1/usage-groups/policy",
  "POST /v1/usage-groups/read",
  "PUT /v1/usage-groups/limit",
  "POST /v1/usage-groups/report",
  "GET /v1/organization",
  "GET /v1/approved-members",
  "PUT /v1/assistants/:assistantID/knowledge-base/files/:fileID",
  "GET /v1/assistants/:assistantID/knowledge-base",
];
const operatorRoutes = ["GET /v1/operator/organizations", "POST /v1/operator/organizations", "PUT /v1/operator/organizations/:organizationID/monthly-token-limit", "POST /v1/operator/organizations/:organizationID/approval", "GET /v1/operator/usage"];

describe("credential paths to an Organization", () => {
  it("give a Member, the operator, or both, no minting credential, key or stored history on any route", async () => {
    const routes = await routeInventory();
    expect(routes).toEqual(expect.arrayContaining(sensitiveRoutes));
    const before = await keyState();
    const reads = routes.filter((route) => !route.startsWith("DELETE "));
    const deletions = routes.filter((route) => route.startsWith("DELETE "));
    expect(await walk(reads, asMember)).toEqual(memberRoutes);
    expect(await walk(reads, asOperator)).toEqual([...operatorRoutes, publicRoute].sort((left, right) => reads.indexOf(left) - reads.indexOf(right)));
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
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key);
    const restrictedKey = (await createTestKey(stack.service.url, stack.key, { name: "restricted", assistantIDs: [assistantID] })).key;
    const requests: [string, string, unknown][] = [
      ["mint", sessionTokenPath(assistantID), { endUserID, promptVariables: { plan: "pro" } }],
      ["createKey", "/v1/api-keys", { name: "matrix" }],
      ["rotate", enrollmentRotationPath, undefined],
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
      for (const [, path, body] of requests) {
        const response = await call(stack.service.url, "POST", path, { ...(await credential()), body: body ?? attackerSigned()[`POST ${path}`] });
        outcomes[name].push(response.status);
      }
    }
    expect(outcomes).toEqual({
      member: [403, 202, 401, 401],
      operator: [401, 401, 401, 401],
      memberAndOperator: [403, 202, 401, 401],
      endUser: [401, 401, 401, 401],
      restricted: [201, 403, 401, 401],
      full: [201, 201, 401, 401],
    });
    expect((await call(stack.service.url, "POST", enrollmentPath, { body: signedEnrollment(stack.organization.enrollmentPrivateKey, { organizationID: stack.organization.organizationID }) })).status).toBe(201);
  });

  it("give no minting credential to any Member token a Clerk administrator, the vendor or Console JavaScript can obtain", async () => {
    const tokens = [
      await issuer.sign({ o: { id: protectedClerk, rol: "admin", per: "org:sys_memberships:manage,org:sys_profile:manage" } }),
      await issuer.sign({ o: undefined, org_id: protectedClerk, org_role: "org:admin" }),
    ];
    for (const key of tokens) {
      const options = { key, origin: consoleOrigin };
      expect((await call(stack.service.url, "GET", "/v1/assistants", options)).status).toBe(200);
      expect((await call(stack.service.url, "POST", sessionTokenPath(randomUUID()), { ...options, body: { endUserID } })).status).toBe(403);
      const requested = await call(stack.service.url, "POST", "/v1/api-keys", { ...options, body: { name: "member-made" } });
      expect(requested).toMatchObject({ status: 202, body: { state: "pending" } });
      expect(JSON.stringify(requested.body)).not.toContain("wek_");
      expect((await call(stack.service.url, "PUT", enrollmentPublicKeyPath, { ...options, body: { enrollmentPublicKey: attackerPair.publicKey } })).status).toBe(404);
      expect((await call(stack.service.url, "POST", enrollmentRotationPath, { ...options, body: attackerSigned()[`POST ${enrollmentRotationPath}`] })).status).toBe(401);
    }
    const invited = { key: await issuer.sign({ o: { id: protectedClerk } }, { subject: "user_just_invited" }), origin: consoleOrigin };
    expect(await call(stack.service.url, "GET", "/v1/assistants", invited)).toMatchObject({ status: 403, body: { error: "memberPendingApproval" } });
    expect(await call(stack.service.url, "POST", "/v1/api-keys", { ...invited, body: { name: "member-made" } })).toMatchObject({ status: 403, body: { error: "memberPendingApproval" } });
    const impersonation = await issuer.sign({ o: { id: protectedClerk }, act: { sub: "user_support" } });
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

describe("Member key requests", () => {
  it("give a Member a pending key, marked with the Member, that mints only once the enrollment key approves it", async () => {
    const { assistantID } = await createTestAssistant(stack.service.url, stack.key);
    const created = await call<{ keyID: string; createdByMember: string | null }>(stack.service.url, "POST", "/v1/api-keys", { key: await issuer.sign({ o: { id: protectedClerk } }, { subject: "user_KeyMaker" }), origin: consoleOrigin, body: { name: "console-made" } });
    expect(created).toMatchObject({ status: 202, body: { createdByMember: "user_KeyMaker", state: "pending" } });
    const owner = signerOptions(stack.service.url, stack.organization.organizationID, stack.organization.enrollmentPrivateKey);
    const approved = await approvePendingKey(owner, await readPendingKey(owner, created.body.keyID));
    expect(approved.createdByMember).toBe("user_KeyMaker");
    expect((await call(stack.service.url, "POST", sessionTokenPath(assistantID), { key: approved.key, body: { endUserID, promptVariables: { plan: "pro" } } })).status).toBe(201);
    const listed = await call<{ apiKeys: { keyID: string; createdByMember: string | null }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: stack.key });
    expect(listed.body.apiKeys.find((key) => key.keyID === created.body.keyID)?.createdByMember).toBe("user_KeyMaker");
    expect(listed.body.apiKeys.find((key) => key.keyID === stack.organization.apiKey.keyID)?.createdByMember).toBeNull();
    const { rows } = await database.query<{ created_by_member: Buffer }>("SELECT created_by_member FROM api_keys WHERE key_id = $1", [created.body.keyID]);
    expect(rows[0]?.created_by_member.toString("latin1")).not.toContain("user_KeyMaker");
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${created.body.keyID}`, { key: stack.key })).status).toBe(204);
  });

  it("binds a key's sealed creator to that key and to its purpose", async () => {
    const made = await call<{ keyID: string }>(stack.service.url, "POST", "/v1/api-keys", { key: await issuer.sign({ o: { id: protectedClerk } }, { subject: "user_Copied" }), origin: consoleOrigin, body: { name: "member-made" } });
    expect(made.status).toBe(202);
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
