import { randomBytes } from "node:crypto";
import { memberDecisionPath } from "@usewisp/embed-protocol/onboarding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestOrganization } from "../helpers/api.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { linkTestConsole, signedMemberDecision } from "../helpers/onboarding.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const clerkOrganizationID = `org_Named${randomBytes(6).toString("hex")}`;
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL), channelLimits: signedRequestLimits });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
});

describe("GET /v1/organization", () => {
  it("names the caller's Organization to its keys and approved Members only", async () => {
    const organization = await createTestOrganization(stack.service.url, "Named");
    await linkTestConsole(stack.service.url, organization, clerkOrganizationID, ["user_Admin"]);
    const expected = { organizationID: organization.organizationID, name: "Named", hasRecoveryKey: false, hasPasskeys: false };
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: organization.apiKey.key })).toMatchObject({ status: 200, body: expected });
    const admin = await issuer.sign({ o: { id: clerkOrganizationID } }, { subject: "user_Admin" });
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: admin, origin: consoleOrigin })).toMatchObject({ status: 200, body: expected });
    const other = await issuer.sign({ o: { id: clerkOrganizationID } }, { subject: "user_Other" });
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: other, origin: consoleOrigin })).toMatchObject({ status: 403, body: { error: "memberPendingApproval" } });
    expect((await call(stack.service.url, "GET", "/v1/organization")).status).toBe(401);
  });

  it("lists the approved Members of the caller's Organization, and only to its keys and approved Members", async () => {
    const clerkOrganization = `org_Listed${randomBytes(6).toString("hex")}`;
    const organization = await createTestOrganization(stack.service.url, "Listed");
    await linkTestConsole(stack.service.url, organization, clerkOrganization, ["user_First", "user_Second"]);
    const listed = { status: 200, body: { memberUserIDs: ["user_First", "user_Second"] } };
    expect(await call(stack.service.url, "GET", "/v1/approved-members", { key: organization.apiKey.key })).toMatchObject(listed);
    const first = await issuer.sign({ o: { id: clerkOrganization } }, { subject: "user_First" });
    expect(await call(stack.service.url, "GET", "/v1/approved-members", { key: first, origin: consoleOrigin })).toMatchObject(listed);
    const removal = signedMemberDecision(organization.enrollmentPrivateKey, organization, { memberUserID: "user_Second", decision: "remove" });
    expect((await call(stack.service.url, "POST", memberDecisionPath, { body: removal })).status).toBe(204);
    expect(await call(stack.service.url, "GET", "/v1/approved-members", { key: organization.apiKey.key })).toMatchObject({ status: 200, body: { memberUserIDs: ["user_First"] } });
    const second = await issuer.sign({ o: { id: clerkOrganization } }, { subject: "user_Second" });
    expect(await call(stack.service.url, "GET", "/v1/approved-members", { key: second, origin: consoleOrigin })).toMatchObject({ status: 403, body: { error: "memberPendingApproval" } });
    expect((await call(stack.service.url, "GET", "/v1/approved-members")).status).toBe(401);
  });
});
