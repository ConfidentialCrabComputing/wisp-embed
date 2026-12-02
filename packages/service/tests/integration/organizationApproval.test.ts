import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  apiKeyOf,
  consoleLinkPath,
  fingerprintOf,
  organizationRequestPath,
} from "@usewisp/embed-protocol/onboarding";
import type { OrganizationRequestAnswer } from "@usewisp/embed-protocol/onboarding";
import { enroll } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { call, operatorToken } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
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
  signedOrganizationRequest,
} from "../helpers/onboarding.js";
import type { RequestKeys } from "../helpers/onboarding.js";
import { rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const isolated = isolatedDatabase("wisp_embed_organization_approval");
const organizationsPath = "/v1/operator/organizations";
const clerkOrganizationID = `org_Pending${randomBytes(6).toString("hex")}`;
let database: pg.Pool;
let issuer: MemberIssuer;
let stack: Stack;

interface Requested extends OrganizationRequestAnswer {
  keys: RequestKeys;
  key: string;
}

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 2 });
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({
    databaseURL: isolated.url,
    channelLimits: signedRequestLimits,
    memberAuth: memberAuthConfig(issuer.jwksURL),
  });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
  await isolated.drop();
});

async function requestOrganization(name = "Pending"): Promise<Requested> {
  const keys = requestKeys();
  const answer = await call<OrganizationRequestAnswer>(
    stack.service.url,
    "POST",
    organizationRequestPath,
    {
      body: signedOrganizationRequest(
        keys.enrollment.privateKey,
        requestedValues(keys, name),
      ),
    },
  );
  expect(answer.status).toBe(201);
  return {
    ...answer.body,
    keys,
    key: apiKeyOf(answer.body.keyID, keys.apiKeySecret),
  };
}

function asOperator(method: string, path: string, body?: unknown) {
  return call(stack.service.url, method, path, {
    operator: operatorToken,
    body,
  });
}

async function rowCounts(organizationID: string): Promise<number[]> {
  const counts: number[] = [];
  for (const table of [
    "organizations",
    "api_keys",
    "enrollment_requests",
    "approved_members",
  ]) {
    const { rows } = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table} WHERE organization_id = $1`,
      [organizationID],
    );
    counts.push(rows[0]?.count ?? 0);
  }
  return counts;
}

describe("the Operator's view of Organization requests", () => {
  it("lists a request as not approved, with the fingerprint of its enrollment key, then approves it once", async () => {
    const requested = await requestOrganization("Listed");
    const digest = createHash("sha256")
      .update(Buffer.from(requested.keys.enrollment.publicKey, "base64url"))
      .digest();
    const listed = await asOperator("GET", organizationsPath);
    const organizations = listed.body.organizations as Record<
      string,
      unknown
    >[];
    expect(organizations).toContainEqual({
      organizationID: requested.organizationID,
      name: "Listed",
      monthlyTokenLimit: 0,
      clerkOrganizationID: null,
      approved: false,
      enrollmentFingerprint: fingerprintOf(Uint8Array.from(digest)),
      createdAt: expect.any(String),
    });
    expect(organizations).toContainEqual(
      expect.objectContaining({
        organizationID: stack.organization.organizationID,
        approved: true,
      }),
    );
    const approvalPath = `${organizationsPath}/${requested.organizationID}/approval`;
    expect(
      await asOperator("POST", approvalPath, { monthlyTokenLimit: 500 }),
    ).toMatchObject({ status: 200, body: { monthlyTokenLimit: 500 } });
    expect(
      await asOperator("POST", approvalPath, { monthlyTokenLimit: 9 }),
    ).toMatchObject({
      status: 409,
      body: { error: "organizationAlreadyApproved" },
    });
    expect(
      await asOperator(
        "DELETE",
        `${organizationsPath}/${requested.organizationID}/request`,
      ),
    ).toMatchObject({
      status: 409,
      body: { error: "organizationAlreadyApproved" },
    });
    const after = (await asOperator("GET", organizationsPath)).body
      .organizations as Record<string, unknown>[];
    expect(after).toContainEqual(
      expect.objectContaining({
        organizationID: requested.organizationID,
        approved: true,
        monthlyTokenLimit: 500,
      }),
    );
  });

  it("answers 404 for an unknown Organization, refuses a bad limit, and needs the Operator", async () => {
    for (const organizationID of [randomUUID(), "not-a-uuid"]) {
      expect(
        await asOperator(
          "POST",
          `${organizationsPath}/${organizationID}/approval`,
          { monthlyTokenLimit: 1 },
        ),
      ).toMatchObject({ status: 404, body: { error: "organizationNotFound" } });
      expect(
        await asOperator(
          "DELETE",
          `${organizationsPath}/${organizationID}/request`,
        ),
      ).toMatchObject({ status: 404, body: { error: "organizationNotFound" } });
    }
    const requested = await requestOrganization();
    expect(
      (
        await asOperator(
          "POST",
          `${organizationsPath}/${requested.organizationID}/approval`,
          { monthlyTokenLimit: -1 },
        )
      ).status,
    ).toBe(400);
    const anonymous = await call(
      stack.service.url,
      "POST",
      `${organizationsPath}/${requested.organizationID}/approval`,
      { body: { monthlyTokenLimit: 1 } },
    );
    expect(anonymous).toMatchObject({
      status: 401,
      body: { error: "unauthenticated" },
    });
    const withItsOwnKey = await call(
      stack.service.url,
      "DELETE",
      `${organizationsPath}/${requested.organizationID}/request`,
      { key: requested.key },
    );
    expect(withItsOwnKey.status).toBe(401);
  });

  it("rejects a pending Organization and deletes everything it holds", async () => {
    const requested = await requestOrganization();
    const enrolled = await enroll({
      serviceURL: stack.service.url,
      organizationID: requested.organizationID,
      privateKey: requested.keys.enrollment.privateKey,
      verification: "off",
    });
    const link = signedConsoleLink(
      requested.keys.enrollment.privateKey,
      { organizationID: requested.organizationID },
      { clerkOrganizationID, memberUserID: "user_member" },
    );
    expect(
      (await call(stack.service.url, "POST", consoleLinkPath, { body: link }))
        .status,
    ).toBe(204);
    const member = await call(stack.service.url, "GET", "/v1/assistants", {
      key: await issuer.sign(),
      origin: consoleOrigin,
    });
    expect(member).toMatchObject({
      status: 403,
      body: { error: "organizationPendingApproval" },
    });
    expect(
      await call(stack.service.url, "GET", "/v1/assistants", {
        key: enrolled.apiKey.key,
      }),
    ).toMatchObject({
      status: 403,
      body: { error: "organizationPendingApproval" },
    });
    expect(await rowCounts(requested.organizationID)).toEqual([1, 2, 3, 1]);
    expect(
      (
        await asOperator(
          "DELETE",
          `${organizationsPath}/${requested.organizationID}/request`,
        )
      ).status,
    ).toBe(204);
    expect(await rowCounts(requested.organizationID)).toEqual([0, 0, 0, 0]);
    for (const key of [requested.key, enrolled.apiKey.key]) {
      expect(
        await call(stack.service.url, "GET", "/v1/assistants", { key }),
      ).toMatchObject({ status: 401, body: { error: "unauthenticated" } });
    }
    expect(
      (
        await asOperator(
          "DELETE",
          `${organizationsPath}/${requested.organizationID}/request`,
        )
      ).status,
    ).toBe(404);
  });

  it("logs each decision with its action and actor, and no ID", async () => {
    const requested = await requestOrganization();
    const rejected = await requestOrganization();
    stack.logs.length = 0;
    await asOperator(
      "POST",
      `${organizationsPath}/${requested.organizationID}/approval`,
      { monthlyTokenLimit: 1 },
    );
    await asOperator(
      "DELETE",
      `${organizationsPath}/${rejected.organizationID}/request`,
    );
    expect(stack.logs.filter((record) => record.route === "operator")).toEqual([
      {
        route: "operator",
        action: "approveOrganization",
        actor: "operatorToken",
        status: 200,
      },
      {
        route: "operator",
        action: "rejectOrganization",
        actor: "operatorToken",
        status: 204,
      },
    ]);
    const logged = JSON.stringify(stack.logs);
    for (const hidden of [
      requested.organizationID,
      rejected.organizationID,
      requested.keyID,
    ]) {
      expect(logged).not.toContain(hidden);
    }
  });
});

describe("the retention sweep", () => {
  it("deletes a pending Organization after 30 days and keeps a younger one and an approved one", async () => {
    const expired = await requestOrganization();
    const young = await requestOrganization();
    const age =
      "UPDATE organizations SET created_at = now() - make_interval(days => $2) WHERE organization_id = $1";
    await database.query(age, [expired.organizationID, 31]);
    await database.query(age, [young.organizationID, 29]);
    await database.query(age, [stack.organization.organizationID, 31]);
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    expect(await rowCounts(expired.organizationID)).toEqual([0, 0, 0, 0]);
    expect((await rowCounts(young.organizationID))[0]).toBe(1);
    expect((await rowCounts(stack.organization.organizationID))[0]).toBe(1);
  });
});
