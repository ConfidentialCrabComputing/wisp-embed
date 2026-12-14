import { randomBytes } from "node:crypto";
import {
  apiKeyOf,
  organizationRequestPath,
} from "@usewisp/embed-protocol/onboarding";
import type { OrganizationRequestAnswer } from "@usewisp/embed-protocol/onboarding";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maxPendingOrganizationsPerHour, maxRequestsPerOrganization } from "../../src/organizationRequests.js";
import { call, operatorToken } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { signedRequestLimits, signedRotation } from "../helpers/keyApproval.js";
import {
  requestedValues,
  requestKeys,
  signedOrganizationRequest,
} from "../helpers/onboarding.js";
import type { RequestKeys } from "../helpers/onboarding.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const isolated = isolatedDatabase("wisp_embed_organization_requests");
const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
const inUse = { status: 409, body: { error: "enrollmentKeyInUse" } };
let database: pg.Pool;
let stack: Stack;

beforeAll(async () => {
  await isolated.create();
  database = new pg.Pool({ connectionString: isolated.url, max: 2 });
  stack = await startStack({
    databaseURL: isolated.url,
    channelLimits: signedRequestLimits,
  });
});

afterAll(async () => {
  await stack.close();
  await database.end();
  await isolated.drop();
});

function send(body: Record<string, unknown>) {
  return call<OrganizationRequestAnswer>(
    stack.service.url,
    "POST",
    organizationRequestPath,
    { body },
  );
}

function requestFor(keys: RequestKeys, name = "Acme") {
  return signedOrganizationRequest(
    keys.enrollment.privateKey,
    requestedValues(keys, name),
  );
}

async function organizationCount(publicKey: string): Promise<number> {
  const { rows } = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM organizations WHERE enrollment_public_key = $1",
    [Buffer.from(publicKey, "base64url")],
  );
  return rows[0]?.count ?? 0;
}

async function ageRequests(): Promise<void> {
  await database.query(
    "UPDATE organizations SET created_at = created_at - interval '2 hours' WHERE approved_at IS NULL",
  );
}

describe("an Organization request", () => {
  it("creates a pending Organization whose first key works only after approval, with the secret never answered, logged or stored", async () => {
    const keys = requestKeys();
    stack.logs.length = 0;
    const created = await send(requestFor(keys));
    expect(created).toMatchObject({
      status: 201,
      body: { organizationID: expect.any(String), keyID: expect.any(String) },
    });
    expect(Object.keys(created.body).sort()).toEqual([
      "keyID",
      "organizationID",
    ]);
    const key = apiKeyOf(created.body.keyID, keys.apiKeySecret);
    expect(
      await call(stack.service.url, "GET", "/v1/assistants", { key }),
    ).toMatchObject({
      status: 403,
      body: { error: "organizationPendingApproval" },
    });
    const wrongSecret = apiKeyOf(
      created.body.keyID,
      randomBytes(32).toString("base64url"),
    );
    expect(
      await call(stack.service.url, "GET", "/v1/assistants", {
        key: wrongSecret,
      }),
    ).toMatchObject(unauthenticated);
    const { rows } = await database.query<{
      monthly_token_limit: string;
      approved_at: Date | null;
    }>(
      "SELECT monthly_token_limit, approved_at FROM organizations WHERE organization_id = $1",
      [created.body.organizationID],
    );
    expect(rows).toEqual([{ monthly_token_limit: "0", approved_at: null }]);
    const approved = await call(
      stack.service.url,
      "POST",
      `/v1/operator/organizations/${created.body.organizationID}/approval`,
      { operator: operatorToken, body: { monthlyTokenLimit: 1_000_000 } },
    );
    expect(approved).toMatchObject({
      status: 200,
      body: {
        organizationID: created.body.organizationID,
        name: "Acme",
        monthlyTokenLimit: 1_000_000,
      },
    });
    const assistant = await call<{ assistantID: string }>(
      stack.service.url,
      "POST",
      "/v1/assistants",
      { key, body: { ...stack.assistant.document } },
    );
    expect(assistant.status).toBe(201);
    const minted = await call(
      stack.service.url,
      "POST",
      `/v1/assistants/${assistant.body.assistantID}/session-tokens`,
      {
        key,
        body: { endUserID: "end-user-1", promptVariables: { plan: "pro" } },
      },
    );
    expect(minted.status).toBe(201);
    const stored = await database.query<{ dump: string }>(
      "SELECT concat(o::text, k::text) AS dump FROM organizations o JOIN api_keys k USING (organization_id) WHERE o.organization_id = $1",
      [created.body.organizationID],
    );
    const secretHex = Buffer.from(keys.apiKeySecret, "base64url").toString(
      "hex",
    );
    for (const row of stored.rows) {
      expect(row.dump).not.toContain(keys.apiKeySecret);
      expect(row.dump).not.toContain(secretHex);
    }
    expect(JSON.stringify(stack.logs)).not.toContain(keys.apiKeySecret);
    expect(JSON.stringify([created.body, approved.body])).not.toContain(
      keys.apiKeySecret,
    );
  });

  it("refuses a bad signature, a signature by another key, a signature over another secret and a stale timestamp", async () => {
    const keys = requestKeys();
    const values = requestedValues(keys);
    const garbled = {
      ...signedOrganizationRequest(keys.enrollment.privateKey, values),
      signature: randomBytes(64).toString("base64url"),
    };
    const otherKey = signedOrganizationRequest(
      generateEnrollmentKeyPair().privateKey,
      values,
    );
    const otherSecret = signedOrganizationRequest(
      keys.enrollment.privateKey,
      values,
      { ...values, apiKeySecret: randomBytes(32).toString("base64url") },
    );
    const recoverySigned = signedOrganizationRequest(
      keys.recovery.privateKey,
      values,
    );
    const stale = signedOrganizationRequest(
      keys.enrollment.privateKey,
      values,
      values,
      Math.floor(Date.now() / 1000) - 600,
    );
    for (const body of [
      garbled,
      otherKey,
      otherSecret,
      recoverySigned,
      stale,
    ]) {
      expect(await send(body)).toMatchObject(unauthenticated);
    }
    expect(await organizationCount(keys.enrollment.publicKey)).toBe(0);
  });

  it("refuses the same key for enrollment and recovery, and keys that are not Ed25519 points", async () => {
    const keys = requestKeys();
    const same = requestedValues({ ...keys, recovery: keys.enrollment });
    expect(
      await send(signedOrganizationRequest(keys.enrollment.privateKey, same)),
    ).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
    const notAPoint = {
      ...requestedValues(keys),
      recoveryPublicKey: Buffer.alloc(32).toString("base64url"),
    };
    expect(
      (
        await send(
          signedOrganizationRequest(keys.enrollment.privateKey, notAPoint),
        )
      ).status,
    ).toBe(400);
    const shortSecret = {
      ...requestedValues(keys),
      apiKeySecret: randomBytes(16).toString("base64url"),
    };
    expect(
      (
        await send(
          signedOrganizationRequest(keys.enrollment.privateKey, shortSecret),
        )
      ).status,
    ).toBe(400);
  });

  it("refuses a replayed request ID", async () => {
    const body = requestFor(requestKeys());
    expect((await send(body)).status).toBe(201);
    expect(await send(body)).toMatchObject({
      status: 409,
      body: { error: "requestReplayed" },
    });
  });

  it("answers a retry after a lost answer with the same IDs and creates one Organization only", async () => {
    const keys = requestKeys();
    const first = await send(requestFor(keys));
    const retry = await send(requestFor(keys));
    expect(first.status).toBe(201);
    expect(retry).toEqual({ ...first, status: 200, headers: retry.headers });
    expect(await organizationCount(keys.enrollment.publicKey)).toBe(1);
  });

  it("gives two copies of a first request sent together the same Organization", async () => {
    const keys = requestKeys();
    const answers = await Promise.all([send(requestFor(keys)), send(requestFor(keys))]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 201]);
    expect(answers[0]?.body).toEqual(answers[1]?.body);
    expect(await organizationCount(keys.enrollment.publicKey)).toBe(1);
  });

  it(`answers at most ${maxRequestsPerOrganization} signed requests of one Organization, so retries cannot flood the service`, async () => {
    const keys = requestKeys();
    expect((await send(requestFor(keys))).status).toBe(201);
    const answers = [];
    for (let attempt = 1; attempt < maxRequestsPerOrganization + 2; attempt += 1) {
      answers.push((await send(requestFor(keys))).status);
    }
    expect(answers).toEqual([...Array<number>(maxRequestsPerOrganization - 1).fill(200), 429, 429]);
    expect(await organizationCount(keys.enrollment.publicKey)).toBe(1);
  });

  it("refuses an enrollment key that another request or an approved Organization holds", async () => {
    const keys = requestKeys();
    expect((await send(requestFor(keys))).status).toBe(201);
    expect(
      await send(
        requestFor({
          ...keys,
          apiKeySecret: randomBytes(32).toString("base64url"),
        }),
      ),
    ).toMatchObject(inUse);
    expect(
      await send(
        requestFor({ ...keys, recovery: generateEnrollmentKeyPair() }),
      ),
    ).toMatchObject(inUse);
    const pair = generateEnrollmentKeyPair();
    const operatorMade = await call(
      stack.service.url,
      "POST",
      "/v1/operator/organizations",
      {
        operator: operatorToken,
        body: {
          name: "Operator-made",
          monthlyTokenLimit: 1,
          enrollmentPublicKey: pair.publicKey,
        },
      },
    );
    expect(operatorMade.status).toBe(201);
    expect(
      await send(requestFor({ ...requestKeys(), enrollment: pair })),
    ).toMatchObject(inUse);
    expect(
      await call(stack.service.url, "POST", "/v1/operator/organizations", {
        operator: operatorToken,
        body: {
          name: "Again",
          monthlyTokenLimit: 1,
          enrollmentPublicKey: pair.publicKey,
        },
      }),
    ).toMatchObject(inUse);
    const pendingRotation = signedRotation(keys.enrollment.privateKey, { organizationID: (await send(requestFor(keys))).body.organizationID }, { signer: "enrollment", enrollmentPublicKey: pair.publicKey, revokeAllKeys: false });
    expect(await call(stack.service.url, "POST", enrollmentRotationPath, { body: pendingRotation })).toMatchObject({ status: 403, body: { error: "organizationPendingApproval" } });
    const approvedKeys = requestKeys();
    const pending = await send(requestFor(approvedKeys));
    await call(
      stack.service.url,
      "POST",
      `/v1/operator/organizations/${pending.body.organizationID}/approval`,
      { operator: operatorToken, body: { monthlyTokenLimit: 1 } },
    );
    const afterApproval = await send(requestFor(approvedKeys));
    expect(afterApproval).toMatchObject({ status: 200, body: pending.body });
    const rotation = signedRotation(approvedKeys.enrollment.privateKey, { organizationID: pending.body.organizationID }, { signer: "enrollment", enrollmentPublicKey: pair.publicKey, revokeAllKeys: false });
    expect(await call(stack.service.url, "POST", enrollmentRotationPath, { body: rotation })).toMatchObject(inUse);
    expect(await send(requestFor({ ...approvedKeys, apiKeySecret: randomBytes(32).toString("base64url") }))).toMatchObject(inUse);
  });

  it(`refuses more than ${maxPendingOrganizationsPerHour} new requests an hour, under a parallel burst, but still answers a retry`, async () => {
    await ageRequests();
    const retried = requestKeys();
    expect((await send(requestFor(retried))).status).toBe(201);
    const burst = await Promise.all(
      Array.from({ length: maxPendingOrganizationsPerHour + 5 }, () =>
        send(requestFor(requestKeys())),
      ),
    );
    const statuses = burst.map((answer) => answer.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(
      maxPendingOrganizationsPerHour - 1,
    );
    expect(statuses.filter((status) => status === 429)).toHaveLength(6);
    expect(burst.find((answer) => answer.status === 429)?.body).toEqual({
      error: "tooManyOrganizationRequests",
    });
    expect((await send(requestFor(retried))).status).toBe(200);
    await ageRequests();
    expect((await send(requestFor(requestKeys()))).status).toBe(201);
  });
});
