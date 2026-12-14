import { randomBytes } from "node:crypto";
import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import type { EnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import {
  approvePendingKey,
  readPendingKey,
  rotateEnrollmentKey,
} from "@usewisp/embed-server/keyApproval";
import {
  decideMember,
  generateAPIKeySecret,
  linkConsole,
  requestOrganization,
} from "@usewisp/embed-server/onboarding";
import { KeyApprovalFailed } from "@usewisp/embed-server/signedRequests";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, operatorToken } from "../helpers/api.js";
import { signedRequestLimits } from "../helpers/keyApproval.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const run = randomBytes(6).toString("hex");
const clerkOrganizationID = `org_Journey${run}`;
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  issuer = await startMemberIssuer(`org_Unused${run}`);
  stack = await startStack({
    memberAuth: {
      ...memberAuthConfig(issuer.jwksURL),
      operatorOrganizationID: `org_Operators${run}`,
    },
    channelLimits: signedRequestLimits,
  });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
});

function signer(organizationID: string, pair: EnrollmentKeyPair) {
  return {
    serviceURL: stack.service.url,
    organizationID,
    privateKey: pair.privateKey,
    verification: "off" as const,
  };
}

async function refusal(work: Promise<unknown>): Promise<number | undefined> {
  const failed = await work.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (
    failed instanceof KeyApprovalFailed &&
    failed.failure.failure === "refused"
  ) {
    return failed.failure.httpStatus;
  }
  return undefined;
}

async function asMember(userID: string, method = "GET", body?: unknown) {
  const key = await issuer.sign(
    { o: { id: clerkOrganizationID } },
    { subject: userID },
  );
  return call<Record<string, unknown>>(
    stack.service.url,
    method,
    "/v1/api-keys",
    { key, origin: consoleOrigin, body },
  );
}

async function withKey(key: string) {
  return call(stack.service.url, "GET", "/v1/api-keys", { key });
}

describe("an Organization that loses its enrollment key", () => {
  it("onboards, loses the enrollment key, recovers with the recovery key, and the old keys sign nothing", async () => {
    const firstEnrollment = generateEnrollmentKeyPair();
    const firstRecovery = generateEnrollmentKeyPair();
    const requested = await requestOrganization(
      { serviceURL: stack.service.url, verification: "off" },
      {
        name: "Journey",
        enrollmentPrivateKey: firstEnrollment.privateKey,
        enrollmentPublicKey: firstEnrollment.publicKey,
        recoveryPublicKey: firstRecovery.publicKey,
        apiKeySecret: generateAPIKeySecret(),
      },
    );
    const { organizationID } = requested;
    expect(await withKey(requested.apiKey)).toMatchObject({
      status: 403,
      body: { error: "organizationPendingApproval" },
    });
    const approval = await call(
      stack.service.url,
      "POST",
      `/v1/operator/organizations/${organizationID}/approval`,
      { operator: operatorToken, body: { monthlyTokenLimit: 1_000_000 } },
    );
    expect(approval.status).toBe(200);
    expect((await withKey(requested.apiKey)).status).toBe(200);

    await linkConsole(signer(organizationID, firstEnrollment), {
      clerkOrganizationID,
      memberUserID: "user_Admin",
    });
    expect((await asMember("user_Admin")).status).toBe(200);
    expect(await asMember("user_Other")).toMatchObject({
      status: 403,
      body: { error: "memberPendingApproval" },
    });
    const before = await asMember("user_Admin", "POST", {
      name: "before the loss",
    });
    expect(before.status).toBe(202);

    const secondEnrollment = generateEnrollmentKeyPair();
    const secondRecovery = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(signer(organizationID, firstRecovery), {
      signer: "recovery",
      enrollmentPublicKey: secondEnrollment.publicKey,
      recoveryPublicKey: secondRecovery.publicKey,
      revokeAllKeys: true,
    });

    expect((await withKey(requested.apiKey)).status).toBe(401);
    expect(
      await refusal(
        readPendingKey(
          signer(organizationID, firstEnrollment),
          String(before.body.keyID),
        ),
      ),
    ).toBe(401);
    expect(
      await refusal(
        linkConsole(signer(organizationID, firstEnrollment), {
          clerkOrganizationID,
          memberUserID: "user_Wisp",
        }),
      ),
    ).toBe(401);
    expect(
      await refusal(
        decideMember(signer(organizationID, firstEnrollment), {
          memberUserID: "user_Wisp",
          decision: "approve",
        }),
      ),
    ).toBe(401);
    await expect(enroll({ serviceURL: stack.service.url, organizationID, privateKey: firstEnrollment.privateKey, verification: "off" })).rejects.toMatchObject({ failure: { failure: "refused", httpStatus: 401 } });
    const oldRecovery = {
      signer: "recovery" as const,
      enrollmentPublicKey: generateEnrollmentKeyPair().publicKey,
      revokeAllKeys: true,
    };
    expect(
      await refusal(
        rotateEnrollmentKey(signer(organizationID, firstRecovery), oldRecovery),
      ),
    ).toBe(401);
    expect(await asMember("user_Wisp")).toMatchObject({
      status: 403,
      body: { error: "memberPendingApproval" },
    });
    expect(
      await refusal(
        readPendingKey(
          signer(organizationID, secondEnrollment),
          String(before.body.keyID),
        ),
      ),
    ).toBe(404);

    const enrolled = await enroll({
      serviceURL: stack.service.url,
      organizationID,
      privateKey: secondEnrollment.privateKey,
      verification: "off",
    });
    expect((await withKey(enrolled.apiKey.key)).status).toBe(200);
    expect((await asMember("user_Admin")).status).toBe(200);
    const requestedAfter = await asMember("user_Admin", "POST", {
      name: "after the recovery",
    });
    const pending = await readPendingKey(
      signer(organizationID, secondEnrollment),
      String(requestedAfter.body.keyID),
    );
    const approved = await approvePendingKey(
      signer(organizationID, secondEnrollment),
      pending,
    );
    expect((await withKey(approved.key)).status).toBe(200);
    await decideMember(signer(organizationID, secondEnrollment), {
      memberUserID: "user_Other",
      decision: "approve",
    });
    expect((await asMember("user_Other")).status).toBe(200);

    const thirdEnrollment = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(signer(organizationID, secondRecovery), {
      signer: "recovery",
      enrollmentPublicKey: thirdEnrollment.publicKey,
      revokeAllKeys: false,
    });
    expect((await withKey(approved.key)).status).toBe(200);
    expect(
      await refusal(
        decideMember(signer(organizationID, secondEnrollment), {
          memberUserID: "user_Wisp",
          decision: "approve",
        }),
      ),
    ).toBe(401);
    await decideMember(signer(organizationID, thirdEnrollment), {
      memberUserID: "user_Other",
      decision: "remove",
    });
    expect(await asMember("user_Other")).toMatchObject({
      status: 403,
      body: { error: "memberPendingApproval" },
    });
  });
});
