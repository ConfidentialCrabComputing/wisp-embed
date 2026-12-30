import { randomBytes, randomUUID } from "node:crypto";
import { copilotSessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copilotEndUserID, copilotEndUserPurpose } from "../../src/copilotRoutes.js";
import { deriveKey } from "../../src/rootKey.js";
import { sessionTokenPurpose, verifySessionToken } from "../../src/sessionTokens.js";
import { call, createTestAssistant, createTestOrganization, publicDocument, testDocument } from "../helpers/api.js";
import type { TestAssistant, TestOrganization } from "../helpers/api.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import type { ServiceLogRecord } from "../../src/log.js";
import { linkTestConsole } from "../helpers/onboarding.js";
import { rootKey, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const run = randomBytes(6).toString("hex");
const memberClerk = `org_Member${run}`;
const secondClerk = `org_Second${run}`;
let issuer: MemberIssuer;
let wisp: Stack;
let copilot: TestAssistant;
let member: TestOrganization;
let second: TestOrganization;
let service: Awaited<ReturnType<typeof startTestService>>;
let unconfigured: Awaited<ReturnType<typeof startTestService>>;
let missing: Awaited<ReturnType<typeof startTestService>>;
let withoutBackend: Awaited<ReturnType<typeof startTestService>>;
let keyBound: Awaited<ReturnType<typeof startTestService>>;
const logged: ServiceLogRecord[] = [];

beforeAll(async () => {
  issuer = await startMemberIssuer(memberClerk);
  const memberAuth = memberAuthConfig(issuer.jwksURL);
  wisp = await startStack({ memberAuth });
  copilot = await createTestAssistant(wisp.service.url, wisp.key, testDocument({ name: "Console Copilot", prompt: { template: "You help Members.", variables: [] }, allowedOrigins: [consoleOrigin] }));
  const settings = { organizationID: wisp.organization.organizationID, assistantID: copilot.assistantID };
  service = await startTestService(serviceConfig(wisp.fake, { memberAuth, copilot: settings }), (record) => {
    logged.push(record);
  });
  unconfigured = await startTestService(serviceConfig(wisp.fake, { memberAuth }));
  missing = await startTestService(serviceConfig(wisp.fake, { memberAuth, copilot: { ...settings, assistantID: randomUUID() } }));
  const publicAssistant = await createTestAssistant(wisp.service.url, wisp.key, publicDocument({ name: "Public" }));
  withoutBackend = await startTestService(serviceConfig(wisp.fake, { memberAuth, copilot: { ...settings, assistantID: publicAssistant.assistantID } }));
  const keyBoundAssistant = await createTestAssistant(wisp.service.url, wisp.key, testDocument({ name: "Key bound", access: "browserKey" }));
  keyBound = await startTestService(serviceConfig(wisp.fake, { memberAuth, copilot: { ...settings, assistantID: keyBoundAssistant.assistantID } }));
  member = await createTestOrganization(service.url, "Member", memberClerk);
  await linkTestConsole(service.url, member, memberClerk, ["user_member", "user_other"]);
  second = await createTestOrganization(service.url, "Second", secondClerk);
  await linkTestConsole(service.url, second, secondClerk, ["user_member"]);
});

afterAll(async () => {
  await service.close();
  await unconfigured.close();
  await missing.close();
  await withoutBackend.close();
  await keyBound.close();
  await wisp.close();
  await issuer.close();
});

async function mint(serviceURL: string, subject = "user_member", clerkOrganizationID = memberClerk) {
  const key = await issuer.sign({ o: { id: clerkOrganizationID } }, { subject });
  return call<{ token: string; expiresAt: string; expiresIn: number }>(serviceURL, "POST", copilotSessionTokenPath, { key, origin: consoleOrigin });
}

function claimsOf(token: string) {
  const verification = verifySessionToken(deriveKey(rootKey, sessionTokenPurpose), token, Math.floor(Date.now() / 1000));
  if (verification.state !== "valid") {
    throw new Error(`The token is ${verification.state}`);
  }
  return verification.claims;
}

describe("the Copilot Session Token route", () => {
  it("gives a Member of any Organization a token of the configured Copilot only, with a keyed End User ID", async () => {
    const minted = await mint(service.url);
    expect(minted.status).toBe(201);
    expect(minted.body.expiresIn).toBeGreaterThan(0);
    const claims = claimsOf(minted.body.token);
    expect(claims).toMatchObject({ organizationID: wisp.organization.organizationID, assistantID: copilot.assistantID, promptVariables: {} });
    const expected = copilotEndUserID(deriveKey(rootKey, copilotEndUserPurpose), member.organizationID, "user_member");
    expect(claims.endUserID).toBe(expected);
    expect(claims.endUserID).toMatch(/^member-[A-Za-z0-9_-]{43}$/);
    for (const clear of ["user_member", memberClerk, member.organizationID]) {
      expect(claims.endUserID).not.toContain(clear);
    }
  });

  it("keeps one stable End User ID per Member and Organization", async () => {
    const first = claimsOf((await mint(service.url)).body.token).endUserID;
    const again = claimsOf((await mint(service.url)).body.token).endUserID;
    const otherMember = claimsOf((await mint(service.url, "user_other")).body.token).endUserID;
    const otherOrganization = claimsOf((await mint(service.url, "user_member", secondClerk)).body.token).endUserID;
    expect(again).toBe(first);
    expect(new Set([first, otherMember, otherOrganization]).size).toBe(3);
    expect(copilotEndUserID(randomBytes(32), member.organizationID, "user_member")).not.toBe(first);
  });

  it("lets the token reach the Copilot's Conversations and nothing of the Member's Organization", async () => {
    const { token } = (await mint(service.url)).body;
    const listed = await call(service.url, "GET", `/v1/assistants/${copilot.assistantID}/conversations`, { key: token, origin: consoleOrigin });
    expect(listed.status).toBe(200);
    const memberAssistant = await createTestAssistant(service.url, member.apiKey.key);
    const foreign = await call(service.url, "GET", `/v1/assistants/${memberAssistant.assistantID}/conversations`, { key: token, origin: consoleOrigin });
    expect([foreign.status, foreign.body]).toEqual([401, { error: "unauthenticated" }]);
    const sibling = await createTestAssistant(wisp.service.url, wisp.key, testDocument({ allowedOrigins: [consoleOrigin] }));
    const inWisp = await call(service.url, "GET", `/v1/assistants/${sibling.assistantID}/conversations`, { key: token, origin: consoleOrigin });
    expect([inWisp.status, inWisp.body]).toEqual([401, { error: "unauthenticated" }]);
    const management = await call(service.url, "GET", "/v1/assistants", { key: token, origin: consoleOrigin });
    expect(management.status).toBe(401);
  });

  it("refuses an API key, no credential and a Member token from another origin", async () => {
    const byKey = await call(service.url, "POST", copilotSessionTokenPath, { key: member.apiKey.key });
    expect([byKey.status, byKey.body]).toEqual([403, { error: "forbidden" }]);
    const anonymous = await call(service.url, "POST", copilotSessionTokenPath, {});
    expect([anonymous.status, anonymous.body]).toEqual([401, { error: "unauthenticated" }]);
    const elsewhere = await call(service.url, "POST", copilotSessionTokenPath, { key: await issuer.sign(), origin: "https://elsewhere.example" });
    expect(elsewhere.status).toBe(401);
  });

  it("refuses a Member the Organization has not approved, and an Organization the Console does not know", async () => {
    const stranger = await mint(service.url, "user_stranger");
    expect([stranger.status, stranger.body]).toEqual([403, { error: "memberPendingApproval" }]);
    const unknown = await mint(service.url, "user_member", `org_Unknown${run}`);
    expect([unknown.status, unknown.body]).toEqual([403, { error: "clerkOrganizationNotLinked" }]);
  });

  it("never logs the Copilot End User ID nor the Member's Clerk IDs", async () => {
    const { token } = (await mint(service.url)).body;
    expect((await call(service.url, "GET", `/v1/assistants/${copilot.assistantID}/conversations`, { key: token, origin: consoleOrigin })).status).toBe(200);
    const endUserID = copilotEndUserID(deriveKey(rootKey, copilotEndUserPurpose), member.organizationID, "user_member");
    const output = JSON.stringify(logged);
    expect(logged.length).toBeGreaterThan(0);
    for (const identifier of [endUserID, "user_member", memberClerk]) {
      expect(output).not.toContain(identifier);
    }
  });

  it("answers copilotUnavailable when no Copilot is configured, the configured one is gone, it has no backend or it binds history to a Browser Key", async () => {
    for (const target of [unconfigured, missing, withoutBackend, keyBound]) {
      const answer = await mint(target.url);
      expect([answer.status, answer.body]).toEqual([404, { error: "copilotUnavailable" }]);
    }
  });
});
