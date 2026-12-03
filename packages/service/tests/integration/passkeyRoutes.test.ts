import { randomBytes } from "node:crypto";
import pg from "pg";
import {
  keyDecisionMessage,
  keyDecisionPath,
  pendingKeyReadMessage,
  pendingKeyReadPath,
} from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import {
  consoleLinkMessage,
  consoleLinkPath,
  memberDecisionPath,
} from "@usewisp/embed-protocol/onboarding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestOrganization } from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import {
  passkeyMemberDecision,
  passkeySigned,
  registerTestPasskey,
} from "../helpers/passkeys.js";
import { holdOrganizationRow } from "../helpers/rowLock.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";
import type { SoftAuthenticator } from "../helpers/softAuthenticator.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
let issuer: MemberIssuer;
let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL, max: 3 });

beforeAll(async () => {
  issuer = await startMemberIssuer(
    `org_PasskeyRoutes${randomBytes(6).toString("hex")}`,
  );
  stack = await startStack({
    memberAuth: memberAuthConfig(issuer.jwksURL),
    channelLimits: signedRequestLimits,
  });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

function send(path: string, body: Record<string, unknown>) {
  return call(stack.service.url, "POST", path, { body });
}

async function withPasskey(
  options: { synced?: boolean } = {},
): Promise<{
  organization: TestOrganization;
  clerkOrganizationID: string;
  authenticator: SoftAuthenticator;
}> {
  const clerkOrganizationID = `org_R${randomBytes(8).toString("hex")}`;
  const organization = await createTestOrganization(
    stack.service.url,
    "Routes",
    clerkOrganizationID,
  );
  const authenticator = createSoftAuthenticator(options);
  await registerTestPasskey(stack.service.url, organization, authenticator);
  return { organization, clerkOrganizationID, authenticator };
}

async function approvedMembers(organizationID: string): Promise<number> {
  const { rows } = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM approved_members WHERE organization_id = $1",
    [organizationID],
  );
  return rows[0]?.count ?? 0;
}

async function decide(
  authenticator: SoftAuthenticator,
  organization: TestOrganization,
  pending: PendingKey,
  decision: "approve" | "reject",
) {
  const decided = {
    keyID: pending.keyID,
    decision,
    name: pending.name,
    assistantIDs: pending.assistantIDs,
  };
  const fields = passkeySigned(
    authenticator,
    organization,
    (organizationID, requestID, timestamp) =>
      keyDecisionMessage(organizationID, requestID, timestamp, decided),
  );
  return send(keyDecisionPath, { ...fields, ...decided });
}

describe("the operational routes signed with a passkey", () => {
  it("links the Console to another Clerk Organization", async () => {
    const { organization, authenticator } = await withPasskey();
    const link = {
      clerkOrganizationID: `org_N${randomBytes(8).toString("hex")}`,
      memberUserID: "user_member",
    };
    const fields = passkeySigned(
      authenticator,
      organization,
      (organizationID, requestID, timestamp) =>
        consoleLinkMessage(organizationID, requestID, timestamp, link),
    );
    expect((await send(consoleLinkPath, { ...fields, ...link })).status).toBe(
      204,
    );
    expect(
      (await call(stack.service.url, "GET", "/v1/organization", { key: organization.apiKey.key })).body,
    ).toMatchObject({ hasPasskeys: true });
    const { rows } = await database.query<{ clerk_organization_id: string }>(
      "SELECT clerk_organization_id FROM organizations WHERE organization_id = $1",
      [organization.organizationID],
    );
    expect(rows[0]?.clerk_organization_id).toBe(link.clerkOrganizationID);
  });

  it("reads, approves and rejects pending keys", async () => {
    const { organization, clerkOrganizationID, authenticator } =
      await withPasskey();
    const asMember = async (name: string) =>
      call<{ keyID: string }>(stack.service.url, "POST", "/v1/api-keys", {
        key: await issuer.sign({ o: { id: clerkOrganizationID } }),
        origin: consoleOrigin,
        body: { name },
      });
    const read = async (keyID: string) => {
      const fields = passkeySigned(
        authenticator,
        organization,
        (organizationID, requestID, timestamp) =>
          pendingKeyReadMessage(organizationID, requestID, timestamp, keyID),
      );
      return (
        await call<PendingKey>(stack.service.url, "POST", pendingKeyReadPath, {
          body: { ...fields, keyID },
        })
      ).body;
    };
    const kept = await read((await asMember("kept")).body.keyID);
    const approved = await decide(authenticator, organization, kept, "approve");
    expect(approved).toMatchObject({
      status: 200,
      body: { keyID: kept.keyID, key: expect.stringMatching(/^wek_/) },
    });
    expect(
      (
        await call(stack.service.url, "GET", "/v1/assistants", {
          key: String((approved.body as { key: string }).key),
        })
      ).status,
    ).toBe(200);
    const dropped = await read((await asMember("dropped")).body.keyID);
    expect(
      (await decide(authenticator, organization, dropped, "reject")).status,
    ).toBe(204);
    const { rows } = await database.query(
      "SELECT 1 FROM api_keys WHERE key_id = $1",
      [dropped.keyID],
    );
    expect(rows).toHaveLength(0);
  });
});

describe("a passkey checked again under the Organization lock", () => {
  it("refuses an assertion verified before the passkey was removed", async () => {
    const { organization, authenticator } = await withPasskey();
    const before = await approvedMembers(organization.organizationID);
    const lock = await holdOrganizationRow(
      database,
      organization.organizationID,
    );
    try {
      const decision = send(
        memberDecisionPath,
        passkeyMemberDecision(authenticator, organization),
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      await lock.run(
        "DELETE FROM organization_passkeys WHERE organization_id = $1",
        [organization.organizationID],
      );
      await lock.commit();
      expect(await decision).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(await approvedMembers(organization.organizationID)).toBe(before);
  });

  it("lets only one of two assertions with the same counter through, for a passkey on one device", async () => {
    const { organization, authenticator } = await withPasskey({
      synced: false,
    });
    const before = await approvedMembers(organization.organizationID);
    const lock = await holdOrganizationRow(
      database,
      organization.organizationID,
    );
    try {
      const both = [
        send(
          memberDecisionPath,
          passkeyMemberDecision(authenticator, organization, { counter: 5 }),
        ),
        send(
          memberDecisionPath,
          passkeyMemberDecision(authenticator, organization, { counter: 5 }),
        ),
      ];
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      const statuses = (await Promise.all(both))
        .map((answer) => answer.status)
        .sort();
      expect(statuses).toEqual([204, 401]);
    } finally {
      await lock.release();
    }
    expect(await approvedMembers(organization.organizationID)).toBe(before + 1);
  });
});
