import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestOrganization } from "../helpers/api.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import { consoleOrigin, memberAuthConfig, startMemberIssuer } from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { linkTestConsole } from "../helpers/onboarding.js";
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
    const expected = { organizationID: organization.organizationID, name: "Named" };
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: organization.apiKey.key })).toMatchObject({ status: 200, body: expected });
    const admin = await issuer.sign({ o: { id: clerkOrganizationID } }, { subject: "user_Admin" });
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: admin, origin: consoleOrigin })).toMatchObject({ status: 200, body: expected });
    const other = await issuer.sign({ o: { id: clerkOrganizationID } }, { subject: "user_Other" });
    expect(await call(stack.service.url, "GET", "/v1/organization", { key: other, origin: consoleOrigin })).toMatchObject({ status: 403, body: { error: "memberPendingApproval" } });
    expect((await call(stack.service.url, "GET", "/v1/organization")).status).toBe(401);
  });
});
