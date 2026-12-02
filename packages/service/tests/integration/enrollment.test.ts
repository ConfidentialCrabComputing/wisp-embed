import { randomBytes } from "node:crypto";
import { enrollmentMessage, enrollmentPath, enrollmentPurpose } from "@usewisp/embed-protocol/enrollment";
import { enrollmentRotationPath, keyDecisionPath, pendingKeyReadPath } from "@usewisp/embed-protocol/keyApproval";
import { enroll, generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { rotateEnrollmentKey } from "@usewisp/embed-server/keyApproval";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sweepRetention } from "../../src/retentionSweep.js";
import { createKeyring, lengthPrefixed } from "../../src/rootKey.js";
import { call, createTestKey, createTestOrganization, operatorToken } from "../helpers/api.js";
import type { CreatedOrganization, TestOrganization } from "../helpers/api.js";
import { enrollmentKeyRow, setEnrollmentKeyRow, signedEnrollment } from "../helpers/enrollment.js";
import { signerOptions } from "../helpers/keyApproval.js";
import { databaseURL, rootKey, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 3 });
let stack: Stack;

beforeAll(async () => {
  stack = await startStack();
});

afterAll(async () => {
  await stack.close();
  await database.end();
});

function post(body: unknown, key?: string) {
  return call(stack.service.url, "POST", enrollmentPath, { body, key });
}

function enrollAs(organization: TestOrganization, privateKey = organization.enrollmentPrivateKey) {
  return enroll({ serviceURL: stack.service.url, organizationID: organization.organizationID, privateKey, verification: "off" });
}

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };

describe("enrollment", () => {
  it("signs over the protocol's encoding", () => {
    const requestID = randomBytes(32);
    expect(Buffer.from(enrollmentMessage("id", new Uint8Array(requestID), 7, "n"))).toEqual(lengthPrefixed([enrollmentPurpose, "id", requestID, "7", "n"]));
  });

  it("turns a valid signature into a full-access key for the expected Organization, named after the request ID", async () => {
    const organization = await createTestOrganization(stack.service.url, "Enrolled");
    const body = signedEnrollment(organization.enrollmentPrivateKey, {
      organizationID: organization.organizationID,
      name: "backend",
    });
    const enrolled = await post(body);
    expect(enrolled).toMatchObject({
      status: 201,
      body: {
        organizationID: organization.organizationID,
        apiKey: {
          name: `backend ${String(body.requestID).slice(0, 16)}`,
          assistantIDs: null,
          lastUsedAt: null,
          key: expect.stringMatching(/^wek_/),
        },
      },
    });
    const key = (enrolled.body.apiKey as { key: string }).key;
    expect(
      (
        await createTestKey(stack.service.url, key, {
          name: "made-by-enrolled",
        })
      ).assistantIDs,
    ).toBeNull();
  });

  it("refuses a wrong Organization, a wrong purpose, a stale or future time, another Organization's key pair and an unknown or unenrolled Organization with one shape", async () => {
    const organization = await createTestOrganization(stack.service.url, "Target");
    const other = await createTestOrganization(stack.service.url, "Neighbour");
    const { organizationID, enrollmentPrivateKey } = organization;
    const now = Math.floor(Date.now() / 1000);
    const unenrolledID = crypto.randomUUID();
    await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, $2, 1)", [unenrolledID, Buffer.from("sealed-name-stand-in")]);
    const refusals = [
      signedEnrollment(enrollmentPrivateKey, {
        organizationID: other.organizationID,
        signedOrganizationID: organizationID,
      }),
      signedEnrollment(enrollmentPrivateKey, { organizationID: other.organizationID }),
      signedEnrollment(enrollmentPrivateKey, {
        organizationID,
        purpose: "wisp-embed/enrollment/v2",
      }),
      signedEnrollment(enrollmentPrivateKey, { organizationID, timestamp: now - 310 }),
      signedEnrollment(enrollmentPrivateKey, { organizationID, timestamp: now + 310 }),
      signedEnrollment(other.enrollmentPrivateKey, { organizationID }),
      signedEnrollment(enrollmentPrivateKey, { organizationID: crypto.randomUUID() }),
      signedEnrollment(enrollmentPrivateKey, { organizationID: unenrolledID }),
      {
        ...signedEnrollment(enrollmentPrivateKey, { organizationID, name: "backend" }),
        name: "other",
      },
    ];
    for (const body of refusals) {
      expect(await post(body), JSON.stringify(body)).toMatchObject(unauthenticated);
    }
    for (const timestamp of [now - 290, now + 290]) {
      expect((await post(signedEnrollment(enrollmentPrivateKey, { organizationID, timestamp }))).status, String(timestamp - now)).toBe(201);
    }
    await database.query("DELETE FROM organizations WHERE organization_id = $1", [unenrolledID]);
  });

  it("is not authenticated by an API key, and its signature authenticates nothing else", async () => {
    const organization = await createTestOrganization(stack.service.url, "Keyed");
    const { organizationID } = organization;
    const valid = signedEnrollment(organization.enrollmentPrivateKey, { organizationID });
    const bodyFor = (method: string) => {
      if (method === "GET") {
        return undefined;
      }
      return valid;
    };
    const unsigned = {
      ...valid,
      signature: randomBytes(64).toString("base64url"),
    };
    expect(await post(unsigned, organization.apiKey.key)).toMatchObject(unauthenticated);
    expect(await post({ organizationID }, organization.apiKey.key)).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
    const targets: [string, string][] = [
      ["GET", "/v1/api-keys"],
      ["POST", "/v1/api-keys"],
      ["GET", "/v1/assistants"],
    ];
    for (const [method, path] of targets) {
      for (const key of [String(valid.signature), `${String(valid.requestID)}.${String(valid.signature)}`]) {
        expect(await call(stack.service.url, method, path, { key, body: bodyFor(method) }), `${method} ${path}`).toMatchObject(unauthenticated);
      }
    }
    const keyID = organization.apiKey.keyID;
    const borrowed = [
      [pendingKeyReadPath, { ...valid, keyID }],
      [keyDecisionPath, { ...valid, keyID, decision: "approve", name: organization.apiKey.name, assistantIDs: null }],
      [enrollmentRotationPath, { ...valid, signer: "enrollment", enrollmentPublicKey: generateEnrollmentKeyPair().publicKey, revokeAllKeys: false }],
    ] as const;
    for (const [path, body] of borrowed) {
      expect(await call(stack.service.url, "POST", path, { body }), path).toMatchObject(unauthenticated);
    }
  });

  it("refuses a malformed request before any check, with the issues", async () => {
    const response = await post({
      organizationID: "not-a-uuid",
      requestID: "short",
      timestamp: 1.5,
      signature: "",
    });
    expect(response).toMatchObject({
      status: 400,
      body: { error: "invalidRequest" },
    });
    expect([...new Set((response.body.issues as { path: string }[]).map((issue) => issue.path))].sort()).toEqual(["organizationID", "requestID", "signature", "timestamp"]);
  });

  it("refuses a replayed request ID, and accepts a fresh repeat", async () => {
    const organization = await createTestOrganization(stack.service.url, "Replayed");
    const body = signedEnrollment(organization.enrollmentPrivateKey, {
      organizationID: organization.organizationID,
    });
    expect((await post(body)).status).toBe(201);
    expect(await post(body)).toMatchObject({
      status: 409,
      body: { error: "enrollmentReplayed" },
    });
    expect((await enrollAs(organization)).organizationID).toBe(organization.organizationID);
    const { rows } = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM enrollment_requests WHERE organization_id = $1", [organization.organizationID]);
    expect(rows[0]?.count).toBe(3);
  });

  it("keeps expired request IDs until the retention sweep, which prunes them for every Organization and keeps the fresh ones", async () => {
    const organization = await createTestOrganization(stack.service.url, "Swept");
    await database.query("UPDATE enrollment_requests SET created_at = now() - interval '16 minutes' WHERE organization_id = $1", [organization.organizationID]);
    const fresh = await enrollAs(organization);
    await database.query("UPDATE enrollment_requests SET created_at = now() - interval '14 minutes' WHERE request_id = $1", [Buffer.from(fresh.requestID, "base64url")]);
    const before = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM enrollment_requests WHERE organization_id = $1", [organization.organizationID]);
    expect(before.rows[0]?.count).toBe(2);
    await sweepRetention(database, createKeyring(rootKey), () => undefined);
    const { rows } = await database.query<{ requestID: Buffer }>("SELECT request_id AS \"requestID\" FROM enrollment_requests WHERE organization_id = $1", [organization.organizationID]);
    expect(rows.map((row) => row.requestID.toString("base64url"))).toEqual([fresh.requestID]);
  });

  it("recovers from a lost answer: a fresh enrollment finds the unrecovered key by its request ID and revokes it", async () => {
    const organization = await createTestOrganization(stack.service.url, "Lost");
    const lost = signedEnrollment(organization.enrollmentPrivateKey, {
      organizationID: organization.organizationID,
    });
    expect((await post(lost)).status).toBe(201);
    const fresh = await enrollAs(organization);
    const listed = await call<{ apiKeys: { keyID: string; name: string }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: fresh.apiKey.key });
    const orphan = listed.body.apiKeys.find((entry) => entry.name.endsWith(String(lost.requestID).slice(0, 16)));
    expect(orphan?.name).toBe(`enrollment ${String(lost.requestID).slice(0, 16)}`);
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${orphan?.keyID ?? ""}`, { key: fresh.apiKey.key })).status).toBe(204);
    const after = await call<{ apiKeys: { keyID: string }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: fresh.apiKey.key });
    expect(after.body.apiKeys.map((entry) => entry.keyID)).not.toContain(orphan?.keyID);
  });

  it("refuses a public key a database writer substituted, including a binding swapped in from another Organization, and works again once restored", async () => {
    const organization = await createTestOrganization(stack.service.url, "Substituted");
    const attacker = await createTestOrganization(stack.service.url, "Attacker");
    const original = await enrollmentKeyRow(database, organization.organizationID);
    const attackerRow = await enrollmentKeyRow(database, attacker.organizationID);
    await database.query("UPDATE organizations SET enrollment_public_key = NULL, enrollment_binding = NULL WHERE organization_id = $1", [attacker.organizationID]);
    await setEnrollmentKeyRow(database, organization.organizationID, { publicKey: attackerRow.publicKey, binding: original.binding });
    await expect(enrollAs(organization, attacker.enrollmentPrivateKey)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 401 },
    });
    await expect(enrollAs(organization)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 401 },
    });
    await setEnrollmentKeyRow(database, organization.organizationID, { publicKey: attackerRow.publicKey, binding: attackerRow.binding });
    await expect(enrollAs(organization, attacker.enrollmentPrivateKey)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 401 },
    });
    await setEnrollmentKeyRow(database, organization.organizationID, { publicKey: original.publicKey, binding: original.binding });
    expect((await enrollAs(organization)).organizationID).toBe(organization.organizationID);
  });

  it("shows the Organization a key it did not receive when the operator enrolled with its own key, rotated, and renamed its key after the Organization's", async () => {
    const organizationPair = generateEnrollmentKeyPair();
    const operatorPair = generateEnrollmentKeyPair();
    const created = await call<CreatedOrganization>(stack.service.url, "POST", "/v1/operator/organizations", {
      operator: operatorToken,
      body: { name: "Rotated after creation", monthlyTokenLimit: 1, enrollmentPublicKey: operatorPair.publicKey },
    });
    const organizationID = created.body.organizationID;
    const operator = await enroll({ serviceURL: stack.service.url, organizationID, privateKey: operatorPair.privateKey, verification: "off" });
    await rotateEnrollmentKey(signerOptions(stack.service.url, organizationID, operatorPair.privateKey), { signer: "enrollment", enrollmentPublicKey: organizationPair.publicKey, revokeAllKeys: false });
    const own = await enroll({ serviceURL: stack.service.url, organizationID, privateKey: organizationPair.privateKey, verification: "off" });
    expect(own.organizationID).toBe(organizationID);
    const hidden = await createTestKey(stack.service.url, operator.apiKey.key, { name: `enrollment ${own.requestID.slice(0, 16)}` });
    expect((await call(stack.service.url, "DELETE", `/v1/api-keys/${operator.apiKey.keyID}`, { key: hidden.key })).status).toBe(204);
    const listed = await call<{ apiKeys: { keyID: string; name: string }[] }>(stack.service.url, "GET", "/v1/api-keys", { key: own.apiKey.key });
    expect(listed.body.apiKeys.every((entry) => entry.name.endsWith(own.requestID.slice(0, 16)))).toBe(true);
    const received = new Set([own.apiKey.keyID]);
    expect(listed.body.apiKeys.filter((entry) => !received.has(entry.keyID)).map((entry) => entry.keyID)).toEqual([hidden.keyID]);
  });

  it("makes the Organization's enrollment fail when the operator registered its own public key at creation", async () => {
    const organizationPair = generateEnrollmentKeyPair();
    const operatorPair = generateEnrollmentKeyPair();
    const created = await call<CreatedOrganization>(stack.service.url, "POST", "/v1/operator/organizations", {
      operator: operatorToken,
      body: {
        name: "Substituted at creation",
        monthlyTokenLimit: 1,
        enrollmentPublicKey: operatorPair.publicKey,
      },
    });
    expect(created.status).toBe(201);
    expect(JSON.stringify(created.body)).not.toMatch(/wek_/);
    await expect(
      enroll({
        serviceURL: stack.service.url,
        organizationID: created.body.organizationID,
        privateKey: organizationPair.privateKey,
        verification: "off",
      }),
    ).rejects.toMatchObject({
      name: "EnrollmentFailed",
      failure: { failure: "refused", httpStatus: 401 },
    });
  });
});
