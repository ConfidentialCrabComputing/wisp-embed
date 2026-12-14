import { enrollmentPublicKeyPath } from "@usewisp/embed-protocol/enrollment";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import { rotateEnrollmentKey } from "@usewisp/embed-server/keyApproval";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestAssistant,
  createTestKey,
  createTestOrganization,
} from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { enrollmentKeyRow } from "../helpers/enrollment.js";
import {
  signedRequestLimits,
  signedRotation,
  signerOptions,
} from "../helpers/keyApproval.js";
import { holdOrganizationRow } from "../helpers/rowLock.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 3 });
let stack: Stack;

beforeAll(async () => {
  stack = await startStack({ channelLimits: signedRequestLimits });
});

afterAll(async () => {
  await stack.close();
  await database.end();
});

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };

function protect(
  organization: TestOrganization,
  enrollmentPublicKey: string,
  revokeAllKeys = true,
) {
  return rotateEnrollmentKey(
    signerOptions(
      stack.service.url,
      organization.organizationID,
      organization.enrollmentPrivateKey,
    ),
    { signer: "enrollment", enrollmentPublicKey, revokeAllKeys },
  );
}

function listKeys(key: string) {
  return call<{ apiKeys: { keyID: string }[] }>(
    stack.service.url,
    "GET",
    "/v1/api-keys",
    { key },
  );
}

async function keyIDs(organization: TestOrganization): Promise<string[]> {
  const { rows } = await database.query<{ key_id: string }>(
    "SELECT key_id FROM api_keys WHERE organization_id = $1",
    [organization.organizationID],
  );
  return rows.map((row) => row.key_id);
}

describe("a leaked full-access key", () => {
  it("cannot replace the enrollment key, so it cannot approve the next keys", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Leaked",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const attacker = generateEnrollmentKeyPair();
    const before = await enrollmentKeyRow(
      database,
      organization.organizationID,
    );
    expect(
      (
        await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
          key: leaked.key,
          body: { enrollmentPublicKey: attacker.publicKey },
        })
      ).status,
    ).toBe(404);
    const forged = signedRotation(
      attacker.privateKey,
      { organizationID: organization.organizationID },
      {
        signer: "enrollment",
        enrollmentPublicKey: attacker.publicKey,
        revokeAllKeys: false,
      },
    );
    expect(
      await call(stack.service.url, "POST", enrollmentRotationPath, {
        key: leaked.key,
        body: forged,
      }),
    ).toMatchObject(unauthenticated);
    expect(
      await enrollmentKeyRow(database, organization.organizationID),
    ).toEqual(before);
    await expect(
      enroll({
        serviceURL: stack.service.url,
        organizationID: organization.organizationID,
        privateKey: attacker.privateKey,
        verification: "off",
      }),
    ).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 401 },
    });
  });

  it("is cut off with every key it created by a rotation that revokes all keys, after which the owner enrolls again", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Cut off",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const assistant = await createTestAssistant(
      stack.service.url,
      organization.apiKey.key,
    );
    const planted = await createTestKey(stack.service.url, leaked.key, {
      name: "planted",
      assistantIDs: [assistant.assistantID],
    });
    const own = generateEnrollmentKeyPair();
    await protect(organization, own.publicKey);
    for (const key of [organization.apiKey.key, leaked.key, planted.key]) {
      expect(await listKeys(key)).toMatchObject(unauthenticated);
    }
    const enrolled = await enroll({
      serviceURL: stack.service.url,
      organizationID: organization.organizationID,
      privateKey: own.privateKey,
      verification: "off",
    });
    expect(
      (await listKeys(enrolled.apiKey.key)).body.apiKeys.map(
        (entry) => entry.keyID,
      ),
    ).toEqual([enrolled.apiKey.keyID]);
  });

  it("keeps every key when revokeAllKeys is false", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Plain rotation",
    );
    const other = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "other" },
    );
    await protect(organization, generateEnrollmentKeyPair().publicKey, false);
    expect((await listKeys(other.key)).status).toBe(200);
    expect(await keyIDs(organization)).toHaveLength(2);
  });

  it("creates nothing once it was revoked while its request waited on the Organization row", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Raced leak",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const lock = await holdOrganizationRow(
      database,
      organization.organizationID,
    );
    try {
      const creation = call(stack.service.url, "POST", "/v1/api-keys", {
        key: leaked.key,
        body: { name: "planted" },
      });
      await waitFor(async () => (await lock.blocked()) === 1);
      await lock.run("DELETE FROM api_keys WHERE key_id = $1", [leaked.keyID]);
      await lock.commit();
      expect(await creation).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(await keyIDs(organization)).toEqual([organization.apiKey.keyID]);
  });

  it("revokes the keys a leaked key created while the protective rotation waited behind them on the Organization row", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Queued leak",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const lock = await holdOrganizationRow(
      database,
      organization.organizationID,
    );
    try {
      const creation = call<{ key: string }>(
        stack.service.url,
        "POST",
        "/v1/api-keys",
        { key: leaked.key, body: { name: "planted" } },
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      const protective = protect(
        organization,
        generateEnrollmentKeyPair().publicKey,
      );
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      const planted = await creation;
      await protective;
      expect(planted.status).toBe(201);
      expect(await listKeys(planted.body.key)).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(await keyIDs(organization)).toEqual([]);
  });

  it("refuses a key creation by the leaked key that waited behind the protective rotation", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Late leak",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const lock = await holdOrganizationRow(
      database,
      organization.organizationID,
    );
    try {
      const protective = protect(
        organization,
        generateEnrollmentKeyPair().publicKey,
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      const creation = call(stack.service.url, "POST", "/v1/api-keys", {
        key: leaked.key,
        body: { name: "planted" },
      });
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      await protective;
      expect(await creation).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(await keyIDs(organization)).toEqual([]);
  });
});
