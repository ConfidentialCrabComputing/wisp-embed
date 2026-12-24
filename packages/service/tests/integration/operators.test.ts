import { createHash, randomBytes } from "node:crypto";
import { consoleLinkPath, fingerprintOf } from "@usewisp/embed-protocol/onboarding";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, operatorToken } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { signedConsoleLink } from "../helpers/onboarding.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const run = randomBytes(6).toString("hex");
const operatorsClerk = `org_Operators${run}`;
const customerClerk = `org_Customer${run}`;
const organizationsPath = "/v1/operator/organizations";
const database = isolatedDatabase("wisp_embed_operators");
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  await database.create();
  issuer = await startMemberIssuer(operatorsClerk);
  stack = await startStack({ databaseURL: database.url, memberAuth: { ...memberAuthConfig(issuer.jwksURL), operatorOrganizationID: operatorsClerk } });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.drop();
});

beforeEach(() => {
  issuer.setMode("keys");
  stack.logs.length = 0;
});

async function asOperator(method: string, path: string, body?: unknown) {
  return call(stack.service.url, method, path, { key: await issuer.sign({}, { subject: "user_operator" }), origin: consoleOrigin, body });
}

function operatorLogs() {
  return stack.logs.filter((record) => record.route === "operator");
}

describe("an Operator signed in to the Console", () => {
  it("lists, creates and limits Organizations, and reads the usage, each logged with the Clerk user", async () => {
    const pair = generateEnrollmentKeyPair();
    const created = await asOperator("POST", organizationsPath, { name: "Northbook", monthlyTokenLimit: 1000, enrollmentPublicKey: pair.publicKey });
    expect(created.status).toBe(201);
    const organizationID = String(created.body.organizationID);
    expect((await asOperator("PUT", `${organizationsPath}/${organizationID}/monthly-token-limit`, { monthlyTokenLimit: 2000 })).status).toBe(200);
    const listed = await asOperator("GET", organizationsPath);
    expect(listed.status).toBe(200);
    const organizations = listed.body.organizations as Record<string, unknown>[];
    expect(organizations).toContainEqual({
      organizationID,
      name: "Northbook",
      monthlyTokenLimit: 2000,
      clerkOrganizationID: null,
      approved: true,
      selfService: false,
      limitRequestedAt: null,
      enrollmentFingerprint: fingerprintOf(Uint8Array.from(createHash("sha256").update(Buffer.from(pair.publicKey, "base64url")).digest())),
      createdAt: expect.any(String),
    });
    expect(organizations).toContainEqual(expect.objectContaining({ organizationID: stack.organization.organizationID, clerkOrganizationID: null }));
    expect(JSON.stringify(listed.body)).not.toMatch(/wek_|enrollmentPublicKey|binding/i);
    expect(JSON.stringify(listed.body)).not.toContain(pair.publicKey);
    expect((await asOperator("GET", "/v1/operator/usage")).status).toBe(200);
    expect(operatorLogs()).toEqual([
      { route: "operator", action: "createOrganization", actor: "user_operator", status: 201 },
      { route: "operator", action: "setMonthlyTokenLimit", actor: "user_operator", status: 200 },
      { route: "operator", action: "listOrganizations", actor: "user_operator", status: 200 },
      { route: "operator", action: "readUsage", actor: "user_operator", status: 200 },
    ]);
    expect(JSON.stringify(stack.logs)).not.toContain(organizationID);
  });

  it("never links the Operators' Clerk Organization to an Organization", async () => {
    const { organizationID, enrollmentPrivateKey } = stack.organization;
    const linked = await call(stack.service.url, "POST", consoleLinkPath, { body: signedConsoleLink(enrollmentPrivateKey, { organizationID }, { clerkOrganizationID: operatorsClerk, memberUserID: "user_operator" }) });
    expect(linked).toMatchObject({ status: 409, body: { error: "operatorOrganization" } });
    const removed = await asOperator("PUT", `${organizationsPath}/${organizationID}/clerk-organization`, { clerkOrganizationID: customerClerk });
    expect(removed).toMatchObject({ status: 404, body: { error: "routeNotFound" } });
  });

  it("logs the refused writes of an admitted Operator with their status, and no ID or body", async () => {
    const missing = "00000000-0000-4000-8000-000000000000";
    const invalid = await asOperator("POST", organizationsPath, { name: "Broken", monthlyTokenLimit: -1, enrollmentPublicKey: "short" });
    const notFound = await asOperator("PUT", `${organizationsPath}/${missing}/monthly-token-limit`, { monthlyTokenLimit: 5 });
    const conflict = await asOperator("POST", `${organizationsPath}/${stack.organization.organizationID}/approval`, { monthlyTokenLimit: 5 });
    expect([invalid.status, notFound.status, conflict.status]).toEqual([400, 404, 409]);
    expect(operatorLogs()).toEqual([
      { route: "operator", action: "createOrganization", actor: "user_operator", status: 400 },
      { route: "operator", action: "setMonthlyTokenLimit", actor: "user_operator", status: 404 },
      { route: "operator", action: "approveOrganization", actor: "user_operator", status: 409 },
    ]);
    const logged = JSON.stringify(stack.logs);
    for (const hidden of [missing, stack.organization.organizationID, operatorsClerk, "Broken"]) {
      expect(logged).not.toContain(hidden);
    }
  });

  it("gives an Operator token no Member access to any Organization", async () => {
    const assistants = await call(stack.service.url, "GET", "/v1/assistants", { key: await issuer.sign(), origin: consoleOrigin });
    expect(assistants.status).toBe(401);
  });

  it("keeps the operator token for scripts, logged as such", async () => {
    expect((await call(stack.service.url, "GET", organizationsPath, { operator: operatorToken })).status).toBe(200);
    expect(operatorLogs()).toEqual([{ route: "operator", action: "listOrganizations", actor: "operatorToken", status: 200 }]);
  });
});

describe("the Operator check", () => {
  it("refuses a Member of another Clerk Organization, another origin, a forged token and a wrong operator token beside a valid one", async () => {
    const attempts = [
      await call(stack.service.url, "GET", organizationsPath, { key: await issuer.sign({ o: { id: customerClerk } }), origin: consoleOrigin }),
      await call(stack.service.url, "GET", organizationsPath, { key: await issuer.sign(), origin: "https://elsewhere.example" }),
      await call(stack.service.url, "GET", organizationsPath, { key: await issuer.sign(), origin: consoleOrigin.replace("https", "http") }),
      await call(stack.service.url, "GET", organizationsPath, { key: await issuer.sign({}, { foreignKey: true }), origin: consoleOrigin }),
      await call(stack.service.url, "GET", organizationsPath, { key: await issuer.sign(), origin: consoleOrigin, operator: "wrong" }),
    ];
    expect(attempts.map((attempt) => [attempt.status, attempt.body])).toEqual(attempts.map(() => [401, { error: "unauthenticated" }]));
    expect(operatorLogs()).toEqual([]);
  });

  it("answers 503 while the Clerk keys cannot be fetched", async () => {
    const token = await issuer.sign({}, { subject: "user_late" });
    issuer.setMode("error");
    const fresh = await startStack({ databaseURL: database.url, memberAuth: { ...memberAuthConfig(issuer.jwksURL), operatorOrganizationID: operatorsClerk } });
    try {
      const answer = await call(fresh.service.url, "GET", organizationsPath, { key: token, origin: consoleOrigin });
      expect(answer).toMatchObject({ status: 503, body: { error: "memberAuthUnavailable" } });
    } finally {
      await fresh.close();
    }
  });

  it("admits no Clerk token when no Operators' Clerk Organization is configured", async () => {
    const plain = await startStack({ databaseURL: database.url, memberAuth: memberAuthConfig(issuer.jwksURL) });
    try {
      const answer = await call(plain.service.url, "GET", organizationsPath, { key: await issuer.sign(), origin: consoleOrigin });
      expect(answer).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    } finally {
      await plain.close();
    }
  });
});
