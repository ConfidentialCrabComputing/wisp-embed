import { randomBytes } from "node:crypto";
import {
  keyDecisionPath,
  pendingKeyReadPath,
} from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import { sessionTokenPath } from "@usewisp/embed-protocol/sessionToken";
import {
  approvePendingKey,
  readPendingKey,
  rejectPendingKey,
} from "@usewisp/embed-server/keyApproval";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestAssistant,
  createTestOrganization,
  operatorToken,
  testDocument,
} from "../helpers/api.js";
import type { CallOptions, TestOrganization } from "../helpers/api.js";
import {
  signedDecision,
  signedRead,
  signerOptions,
  signedRequestLimits,
} from "../helpers/keyApproval.js";
import type { Decision } from "../helpers/keyApproval.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { endUserID, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const clerkOrganizationID = `org_Approval${randomBytes(6).toString("hex")}`;
const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
let issuer: MemberIssuer;
let stack: Stack;
let other: TestOrganization;

beforeAll(async () => {
  issuer = await startMemberIssuer(clerkOrganizationID);
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL), channelLimits: signedRequestLimits });
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${stack.organization.organizationID}/clerk-organization`,
    { operator: operatorToken, body: { clerkOrganizationID } },
  );
  expect(linked.status).toBe(204);
  other = await createTestOrganization(stack.service.url, "Other");
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
});

function owner(privateKey = stack.organization.enrollmentPrivateKey) {
  return signerOptions(
    stack.service.url,
    stack.organization.organizationID,
    privateKey,
  );
}

const own = () => ({ organizationID: stack.organization.organizationID });

async function asMember(): Promise<CallOptions> {
  return {
    key: await issuer.sign({}, { subject: "user_Requester" }),
    origin: consoleOrigin,
  };
}

async function request(
  name: string,
  assistantIDs: string[] | null = null,
): Promise<PendingKey> {
  const answer = await call<{ keyID: string }>(
    stack.service.url,
    "POST",
    "/v1/api-keys",
    { ...(await asMember()), body: { name, assistantIDs } },
  );
  expect(answer.status).toBe(202);
  return readPendingKey(owner(), answer.body.keyID);
}

function decide(body: unknown, options: CallOptions = {}) {
  return call<Record<string, unknown>>(
    stack.service.url,
    "POST",
    keyDecisionPath,
    { ...options, body },
  );
}

function decisionOf(
  pending: PendingKey,
  decision: Decision["decision"] = "approve",
): Decision {
  return {
    keyID: pending.keyID,
    decision,
    name: pending.name,
    assistantIDs: pending.assistantIDs,
  };
}

async function stillPending(pending: PendingKey): Promise<void> {
  expect(await readPendingKey(owner(), pending.keyID)).toEqual(pending);
}

function mint(key: string, assistantID = stack.assistant.assistantID) {
  return call(stack.service.url, "POST", sessionTokenPath(assistantID), {
    key,
    body: { endUserID, promptVariables: { plan: "pro" } },
  });
}

describe("approving a pending key", () => {
  it("reads the request, then returns a working secret only in the approval answer, with the requester kept", async () => {
    const pending = await request("approved-backend");
    expect(pending).toMatchObject({
      name: "approved-backend",
      assistantIDs: null,
      createdByMember: "user_Requester",
      pendingUntil: expect.any(String),
    });
    expect(JSON.stringify(pending)).not.toContain("wek_");
    const approved = await approvePendingKey(owner(), pending);
    expect(approved).toMatchObject({
      keyID: pending.keyID,
      name: pending.name,
      assistantIDs: null,
      createdByMember: "user_Requester",
      createdAt: pending.createdAt,
    });
    expect((await mint(approved.key)).status).toBe(201);
    const listed = await call<{ apiKeys: Record<string, unknown>[] }>(
      stack.service.url,
      "GET",
      "/v1/api-keys",
      { key: approved.key },
    );
    expect(
      listed.body.apiKeys.find((entry) => entry.keyID === pending.keyID),
    ).toMatchObject({
      state: "active",
      pendingUntil: null,
      createdByMember: "user_Requester",
    });
    expect(JSON.stringify(listed.body)).not.toContain(approved.key);
    expect(JSON.stringify(stack.logs)).not.toContain(approved.key.slice(-43));
    await expect(approvePendingKey(owner(), pending)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 404, error: "apiKeyNotFound" },
    });
    await expect(readPendingKey(owner(), pending.keyID)).rejects.toMatchObject({
      failure: { httpStatus: 404 },
    });
    expect((await mint(approved.key)).status).toBe(201);
  });

  it("binds the approved secret to the reach the holder read, in any order", async () => {
    const second = await createTestAssistant(
      stack.service.url,
      stack.key,
      testDocument({ name: "second" }),
    );
    const third = await createTestAssistant(
      stack.service.url,
      stack.key,
      testDocument({ name: "third" }),
    );
    const pending = await request("two-assistants", [
      stack.assistant.assistantID,
      second.assistantID,
    ]);
    const approved = await decide(
      signedDecision(stack.organization.enrollmentPrivateKey, own(), {
        ...decisionOf(pending),
        assistantIDs: [second.assistantID, stack.assistant.assistantID],
      }),
    );
    expect(approved.status).toBe(200);
    const key = String(approved.body.key);
    expect((await mint(key, second.assistantID)).status).toBe(201);
    expect((await mint(key, third.assistantID)).status).toBe(404);
  });

  it("refuses a replayed request ID with requestReplayed, for a decision and for a read", async () => {
    const pending = await request("replayed");
    const read = signedRead(
      stack.organization.enrollmentPrivateKey,
      own(),
      pending.keyID,
    );
    expect(
      (
        await call(stack.service.url, "POST", pendingKeyReadPath, {
          body: read,
        })
      ).status,
    ).toBe(200);
    expect(
      await call(stack.service.url, "POST", pendingKeyReadPath, { body: read }),
    ).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
    const rejection = signedDecision(
      stack.organization.enrollmentPrivateKey,
      own(),
      decisionOf(pending, "reject"),
    );
    expect((await decide(rejection)).status).toBe(204);
    expect(await decide(rejection)).toMatchObject({
      status: 409,
      body: { error: "requestReplayed" },
    });
  });

  it("refuses another key, another Organization's signature, another purpose and a stale time with one shape, and the key stays pending", async () => {
    const pending = await request("forged");
    const decision = decisionOf(pending);
    const now = Math.floor(Date.now() / 1000);
    const read = signedRead(
      stack.organization.enrollmentPrivateKey,
      own(),
      pending.keyID,
    );
    const forged = [
      signedDecision(other.enrollmentPrivateKey, own(), decision),
      signedDecision(
        stack.organization.enrollmentPrivateKey,
        { ...own(), signedOrganizationID: other.organizationID },
        decision,
      ),
      signedDecision(
        stack.organization.enrollmentPrivateKey,
        { ...own(), timestamp: now - 310 },
        decision,
      ),
      signedDecision(
        stack.organization.enrollmentPrivateKey,
        { ...own(), timestamp: now + 310 },
        decision,
      ),
      {
        ...signedDecision(
          stack.organization.enrollmentPrivateKey,
          own(),
          decision,
        ),
        signature: read.signature,
      },
      {
        ...signedDecision(
          stack.organization.enrollmentPrivateKey,
          own(),
          decisionOf(pending, "reject"),
        ),
        decision: "approve",
      },
    ];
    for (const body of forged) {
      expect(await decide(body), JSON.stringify(body)).toMatchObject(
        unauthenticated,
      );
    }
    expect(
      await decide(
        signedDecision(
          stack.organization.enrollmentPrivateKey,
          { organizationID: other.organizationID },
          decision,
        ),
      ),
    ).toMatchObject(unauthenticated);
    await stillPending(pending);
  });

  it("refuses a decision whose name or reach differs from the stored key with pendingKeyChanged, and the key stays pending", async () => {
    const pending = await request("changed");
    const changes: Decision[] = [
      { ...decisionOf(pending), name: "changed-by-console" },
      { ...decisionOf(pending), assistantIDs: [stack.assistant.assistantID] },
      { ...decisionOf(pending, "reject"), name: "changed-by-console" },
    ];
    for (const change of changes) {
      expect(
        await decide(
          signedDecision(
            stack.organization.enrollmentPrivateKey,
            own(),
            change,
          ),
        ),
      ).toMatchObject({ status: 409, body: { error: "pendingKeyChanged" } });
    }
    await stillPending(pending);
    const restricted = await request("restricted-changed", [
      stack.assistant.assistantID,
    ]);
    expect(
      await decide(
        signedDecision(stack.organization.enrollmentPrivateKey, own(), {
          ...decisionOf(restricted),
          assistantIDs: null,
        }),
      ),
    ).toMatchObject({ status: 409, body: { error: "pendingKeyChanged" } });
    await stillPending(restricted);
  });

  it("gives an active key no new secret, and another Organization's holder nothing", async () => {
    const active = stack.organization.apiKey;
    const decision: Decision = {
      keyID: active.keyID,
      decision: "approve",
      name: active.name,
      assistantIDs: null,
    };
    expect(
      await decide(
        signedDecision(
          stack.organization.enrollmentPrivateKey,
          own(),
          decision,
        ),
      ),
    ).toMatchObject({ status: 404, body: { error: "apiKeyNotFound" } });
    expect(
      (
        await call(stack.service.url, "GET", "/v1/assistants", {
          key: stack.key,
        })
      ).status,
    ).toBe(200);
    const pending = await request("not-yours");
    const outsider = signerOptions(
      stack.service.url,
      other.organizationID,
      other.enrollmentPrivateKey,
    );
    await expect(readPendingKey(outsider, pending.keyID)).rejects.toMatchObject(
      { failure: { httpStatus: 404 } },
    );
    await expect(approvePendingKey(outsider, pending)).rejects.toMatchObject({
      failure: { httpStatus: 404 },
    });
    await stillPending(pending);
  });

  it("is refused to a Member token, an API key and the operator token without the enrollment signature", async () => {
    const pending = await request("credential-only");
    const unsigned = {
      ...signedDecision(
        stack.organization.enrollmentPrivateKey,
        own(),
        decisionOf(pending),
      ),
      signature: randomBytes(64).toString("base64url"),
    };
    const credentials: CallOptions[] = [
      await asMember(),
      { key: stack.key },
      { operator: operatorToken },
    ];
    for (const credential of credentials) {
      expect(await decide(unsigned, credential)).toMatchObject(unauthenticated);
      expect(await decide(decisionOf(pending), credential)).toMatchObject({
        status: 400,
        body: { error: "invalidRequest" },
      });
      expect(
        await call(stack.service.url, "POST", pendingKeyReadPath, {
          ...credential,
          body: {
            ...unsigned,
            decision: undefined,
            name: undefined,
            assistantIDs: undefined,
          },
        }),
      ).toMatchObject(unauthenticated);
    }
    await stillPending(pending);
  });

  it("rejects with 204 and deletes the key", async () => {
    const pending = await request("rejected");
    await rejectPendingKey(owner(), pending);
    await expect(readPendingKey(owner(), pending.keyID)).rejects.toMatchObject({
      failure: { httpStatus: 404 },
    });
    const listed = await call<{ apiKeys: { keyID: string }[] }>(
      stack.service.url,
      "GET",
      "/v1/api-keys",
      { key: stack.key },
    );
    expect(listed.body.apiKeys.map((entry) => entry.keyID)).not.toContain(
      pending.keyID,
    );
    await expect(rejectPendingKey(owner(), pending)).rejects.toMatchObject({
      failure: { httpStatus: 404 },
    });
  });
});

describe("reading a pending key", () => {
  it("returns the request to its Organization's enrollment key only", async () => {
    const pending = await request("read-only");
    expect(pending).toEqual({
      keyID: pending.keyID,
      name: "read-only",
      assistantIDs: null,
      createdByMember: "user_Requester",
      createdAt: expect.any(String),
      pendingUntil: expect.any(String),
    });
    await expect(
      readPendingKey(owner(other.enrollmentPrivateKey), pending.keyID),
    ).rejects.toMatchObject({
      failure: {
        failure: "refused",
        httpStatus: 401,
        error: "unauthenticated",
      },
    });
    const forged = signedRead(
      stack.organization.enrollmentPrivateKey,
      { ...own(), signedOrganizationID: other.organizationID },
      pending.keyID,
    );
    expect(
      await call(stack.service.url, "POST", pendingKeyReadPath, {
        body: forged,
      }),
    ).toMatchObject(unauthenticated);
    expect(
      await call(stack.service.url, "POST", pendingKeyReadPath, {
        body: { ...forged, keyID: "short" },
      }),
    ).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
  });
});
