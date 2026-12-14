import { randomBytes } from "node:crypto";
import {
  consoleLinkPath,
  memberDecisionPath,
  organizationRequestPath,
} from "@usewisp/embed-protocol/onboarding";
import type { OrganizationRequestAnswer } from "@usewisp/embed-protocol/onboarding";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestOrganization, operatorToken } from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import {
  requestedValues,
  requestKeys,
  signedConsoleLink,
  signedMemberDecision,
  signedOrganizationRequest,
} from "../helpers/onboarding.js";
import type { ConsoleLink } from "../helpers/onboarding.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const run = randomBytes(6).toString("hex");
const clerk = (name: string) => `org_${name}${run}`;
const operatorsClerk = clerk("Operators");
const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  issuer = await startMemberIssuer(clerk("Unused"));
  stack = await startStack({
    memberAuth: {
      ...memberAuthConfig(issuer.jwksURL),
      operatorOrganizationID: operatorsClerk,
    },
    channelLimits: signedRequestLimits,
  });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

function link(
  organization: TestOrganization,
  values: ConsoleLink,
  privateKey = organization.enrollmentPrivateKey,
) {
  return call(stack.service.url, "POST", consoleLinkPath, {
    body: signedConsoleLink(
      privateKey,
      { organizationID: organization.organizationID },
      values,
    ),
  });
}

function decide(
  organization: TestOrganization,
  memberUserID: string,
  decision: "approve" | "remove",
  privateKey = organization.enrollmentPrivateKey,
) {
  return call(stack.service.url, "POST", memberDecisionPath, {
    body: signedMemberDecision(
      privateKey,
      { organizationID: organization.organizationID },
      { memberUserID, decision },
    ),
  });
}

async function asMember(clerkOrganizationID: string, userID: string) {
  const key = await issuer.sign(
    { o: { id: clerkOrganizationID } },
    { subject: userID },
  );
  return call(stack.service.url, "GET", "/v1/assistants", {
    key,
    origin: consoleOrigin,
  });
}

async function linked(
  name: string,
  member = "user_Admin",
): Promise<{ organization: TestOrganization; clerkID: string }> {
  const organization = await createTestOrganization(stack.service.url, name);
  const clerkID = clerk(name);
  expect(
    (
      await link(organization, {
        clerkOrganizationID: clerkID,
        memberUserID: member,
      })
    ).status,
  ).toBe(204);
  return { organization, clerkID };
}

describe("the console link", () => {
  it("links the Clerk Organization and approves only the named Member", async () => {
    stack.logs.length = 0;
    const { organization, clerkID } = await linked("Named");
    expect((await asMember(clerkID, "user_Admin")).status).toBe(200);
    expect(await asMember(clerkID, "user_Other")).toMatchObject({
      status: 403,
      body: { error: "memberPendingApproval" },
    });
    expect(await asMember(clerk("Nowhere"), "user_Admin")).toMatchObject({
      status: 403,
      body: { error: "clerkOrganizationNotLinked" },
    });
    const { rows } = await database.query<{
      member: Buffer;
      member_hash: Buffer;
    }>(
      "SELECT member, member_hash FROM approved_members WHERE organization_id = $1",
      [organization.organizationID],
    );
    expect(rows).toHaveLength(1);
    expect(
      Buffer.concat([
        rows[0]?.member ?? Buffer.alloc(0),
        rows[0]?.member_hash ?? Buffer.alloc(0),
      ]).toString("latin1"),
    ).not.toContain("user_Admin");
    const logged = JSON.stringify(stack.logs);
    for (const hidden of [
      "user_Admin",
      "user_Other",
      clerkID,
      organization.organizationID,
    ]) {
      expect(logged).not.toContain(hidden);
    }
  });

  it("drops the Members approved for the previous link on a relink", async () => {
    const { organization, clerkID } = await linked("Relinked");
    expect((await decide(organization, "user_Other", "approve")).status).toBe(
      204,
    );
    const next = clerk("RelinkedNext");
    expect(
      (
        await link(organization, {
          clerkOrganizationID: next,
          memberUserID: "user_New",
        })
      ).status,
    ).toBe(204);
    expect((await asMember(next, "user_New")).status).toBe(200);
    for (const userID of ["user_Admin", "user_Other"]) {
      expect(await asMember(next, userID)).toMatchObject({
        status: 403,
        body: { error: "memberPendingApproval" },
      });
      expect(await asMember(clerkID, userID)).toMatchObject({
        status: 403,
        body: { error: "clerkOrganizationNotLinked" },
      });
    }
  });

  it("refuses the Operators' Clerk Organization and one that another Organization holds", async () => {
    const { clerkID } = await linked("Held");
    const organization = await createTestOrganization(
      stack.service.url,
      "Taker",
    );
    expect(
      await link(organization, {
        clerkOrganizationID: operatorsClerk,
        memberUserID: "user_Admin",
      }),
    ).toMatchObject({ status: 409, body: { error: "operatorOrganization" } });
    expect(
      await link(organization, {
        clerkOrganizationID: clerkID,
        memberUserID: "user_Admin",
      }),
    ).toMatchObject({
      status: 409,
      body: { error: "clerkOrganizationAlreadyLinked" },
    });
    expect(await asMember(clerkID, "user_Admin")).toMatchObject({
      status: 200,
    });
  });

  it("refuses a link signed by the recovery key, by another key, over other values, or replayed", async () => {
    const keys = requestKeys();
    const requested = await call<OrganizationRequestAnswer>(
      stack.service.url,
      "POST",
      organizationRequestPath,
      {
        body: signedOrganizationRequest(
          keys.enrollment.privateKey,
          requestedValues(keys),
        ),
      },
    );
    expect(requested.status).toBe(201);
    await call(
      stack.service.url,
      "POST",
      `/v1/operator/organizations/${requested.body.organizationID}/approval`,
      { operator: operatorToken, body: { monthlyTokenLimit: 1 } },
    );
    const organization = {
      organizationID: requested.body.organizationID,
      enrollmentPrivateKey: keys.enrollment.privateKey,
    } as TestOrganization;
    const values = {
      clerkOrganizationID: clerk("Signed"),
      memberUserID: "user_Admin",
    };
    expect(
      await link(organization, values, keys.recovery.privateKey),
    ).toMatchObject(unauthenticated);
    expect(
      await link(organization, values, generateEnrollmentKeyPair().privateKey),
    ).toMatchObject(unauthenticated);
    const swapped = {
      ...signedConsoleLink(
        keys.enrollment.privateKey,
        { organizationID: organization.organizationID },
        values,
      ),
      memberUserID: "user_Attacker",
    };
    expect(
      await call(stack.service.url, "POST", consoleLinkPath, { body: swapped }),
    ).toMatchObject(unauthenticated);
    expect(
      await asMember(values.clerkOrganizationID, "user_Admin"),
    ).toMatchObject({
      status: 403,
      body: { error: "clerkOrganizationNotLinked" },
    });
    const body = signedConsoleLink(
      keys.enrollment.privateKey,
      { organizationID: organization.organizationID },
      values,
    );
    expect(
      (await call(stack.service.url, "POST", consoleLinkPath, { body })).status,
    ).toBe(204);
    expect(
      await call(stack.service.url, "POST", consoleLinkPath, { body }),
    ).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
    expect(
      (await asMember(values.clerkOrganizationID, "user_Admin")).status,
    ).toBe(200);
  });
});

describe("Member decisions", () => {
  it("approves a Member idempotently, then removes them", async () => {
    const { organization, clerkID } = await linked("Decided");
    expect((await decide(organization, "user_Other", "approve")).status).toBe(
      204,
    );
    expect((await decide(organization, "user_Other", "approve")).status).toBe(
      204,
    );
    expect((await asMember(clerkID, "user_Other")).status).toBe(200);
    expect((await decide(organization, "user_Other", "remove")).status).toBe(
      204,
    );
    expect(await asMember(clerkID, "user_Other")).toMatchObject({
      status: 403,
      body: { error: "memberPendingApproval" },
    });
    expect(await decide(organization, "user_Other", "remove")).toMatchObject({
      status: 404,
      body: { error: "memberNotFound" },
    });
    expect((await asMember(clerkID, "user_Admin")).status).toBe(200);
  });

  it("refuses a decision without a Clerk link, by another key, over other values, or replayed", async () => {
    const unlinked = await createTestOrganization(
      stack.service.url,
      "Unlinked",
    );
    expect(await decide(unlinked, "user_Other", "approve")).toMatchObject({
      status: 409,
      body: { error: "clerkOrganizationNotLinked" },
    });
    const { organization, clerkID } = await linked("Guarded");
    expect(
      await decide(
        organization,
        "user_Other",
        "approve",
        generateEnrollmentKeyPair().privateKey,
      ),
    ).toMatchObject(unauthenticated);
    const swapped = {
      ...signedMemberDecision(
        organization.enrollmentPrivateKey,
        { organizationID: organization.organizationID },
        { memberUserID: "user_Other", decision: "remove" },
      ),
      decision: "approve",
    };
    expect(
      await call(stack.service.url, "POST", memberDecisionPath, {
        body: swapped,
      }),
    ).toMatchObject(unauthenticated);
    expect((await asMember(clerkID, "user_Other")).status).toBe(403);
    const body = signedMemberDecision(
      organization.enrollmentPrivateKey,
      { organizationID: organization.organizationID },
      { memberUserID: "user_Other", decision: "approve" },
    );
    expect(
      (await call(stack.service.url, "POST", memberDecisionPath, { body }))
        .status,
    ).toBe(204);
    expect(
      await call(stack.service.url, "POST", memberDecisionPath, { body }),
    ).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
  });

  it("gives an Operator token no way to approve a Member", async () => {
    const { clerkID } = await linked("NoOperator");
    const attempt = await call(stack.service.url, "POST", memberDecisionPath, {
      operator: operatorToken,
      body: { memberUserID: "user_Other", decision: "approve" },
    });
    expect(attempt.status).toBe(400);
    expect((await asMember(clerkID, "user_Other")).status).toBe(403);
  });
});
