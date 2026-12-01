import { enrollmentPublicKeyPath } from "@usewisp/embed-protocol/enrollment";
import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestAssistant, createTestKey, createTestOrganization } from "../helpers/api.js";
import { holdOrganizationRow } from "../helpers/rowLock.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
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

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };

function rotate(
  key: string,
  enrollmentPublicKey: string,
  revokeOtherKeys?: boolean,
) {
  return call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
    key,
    body: { enrollmentPublicKey, revokeOtherKeys },
  });
}

function listKeys(key: string) {
  return call<{ apiKeys: { keyID: string }[] }>(
    stack.service.url,
    "GET",
    "/v1/api-keys",
    { key },
  );
}

describe("a leaked full-access key", () => {
  it("is cut off by a rotation that revokes every other key in the same transaction", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Leaked",
    );
    const leaked = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "leaked" },
    );
    const assistant = await createTestAssistant(stack.service.url, organization.apiKey.key);
    const restricted = await createTestKey(stack.service.url, leaked.key, {
      name: "planted",
      assistantIDs: [assistant.assistantID],
    });
    const attacker = generateEnrollmentKeyPair();
    expect((await rotate(leaked.key, attacker.publicKey)).status).toBe(204);
    const own = generateEnrollmentKeyPair();
    expect(
      (await rotate(organization.apiKey.key, own.publicKey, true)).status,
    ).toBe(204);
    expect(
      (await listKeys(organization.apiKey.key)).body.apiKeys.map(
        (entry) => entry.keyID,
      ),
    ).toEqual([organization.apiKey.keyID]);
    for (const key of [leaked.key, restricted.key]) {
      expect(await listKeys(key)).toMatchObject(unauthenticated);
    }
    expect(await rotate(leaked.key, attacker.publicKey)).toMatchObject(
      unauthenticated,
    );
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
    expect(
      (
        await enroll({
          serviceURL: stack.service.url,
          organizationID: organization.organizationID,
          privateKey: own.privateKey,
          verification: "off",
        })
      ).organizationID,
    ).toBe(organization.organizationID);
  });

  it("keeps every other key when revokeOtherKeys is absent", async () => {
    const organization = await createTestOrganization(
      stack.service.url,
      "Plain rotation",
    );
    const other = await createTestKey(
      stack.service.url,
      organization.apiKey.key,
      { name: "other" },
    );
    expect(
      (
        await rotate(
          organization.apiKey.key,
          generateEnrollmentKeyPair().publicKey,
        )
      ).status,
    ).toBe(204);
    expect((await listKeys(other.key)).status).toBe(200);
  });

  it("rotates nothing and creates nothing once it was revoked while its request waited on the Organization row", async () => {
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
      const rotation = rotate(
        leaked.key,
        generateEnrollmentKeyPair().publicKey,
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      const creation = call(stack.service.url, "POST", "/v1/api-keys", {
        key: leaked.key,
        body: { name: "planted" },
      });
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.run("DELETE FROM api_keys WHERE key_id = $1", [leaked.keyID]);
      await lock.commit();
      expect(await rotation).toMatchObject(unauthenticated);
      expect(await creation).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(
      (await listKeys(organization.apiKey.key)).body.apiKeys.map(
        (entry) => entry.keyID,
      ),
    ).toEqual([organization.apiKey.keyID]);
  });

  it("revokes the keys a leaked key created or enrolled while the protective rotation waited behind them on the Organization row", async () => {
    const organization = await createTestOrganization(stack.service.url, "Queued leak");
    const leaked = await createTestKey(stack.service.url, organization.apiKey.key, { name: "leaked" });
    const attacker = generateEnrollmentKeyPair();
    expect((await rotate(leaked.key, attacker.publicKey)).status).toBe(204);
    const lock = await holdOrganizationRow(database, organization.organizationID);
    try {
      const creation = call<{ key: string }>(stack.service.url, "POST", "/v1/api-keys", { key: leaked.key, body: { name: "planted" } });
      await waitFor(async () => (await lock.blocked()) === 1);
      const enrollment = enroll({ serviceURL: stack.service.url, organizationID: organization.organizationID, privateKey: attacker.privateKey, verification: "off" });
      await waitFor(async () => (await lock.blocked()) === 2);
      const protective = rotate(organization.apiKey.key, generateEnrollmentKeyPair().publicKey, true);
      await waitFor(async () => (await lock.blocked()) === 3);
      await lock.commit();
      const planted = await creation;
      const enrolled = await enrollment;
      expect([planted.status, (await protective).status]).toEqual([201, 204]);
      for (const key of [leaked.key, planted.body.key, enrolled.apiKey.key]) {
        expect(await listKeys(key)).toMatchObject(unauthenticated);
      }
    } finally {
      await lock.release();
    }
    expect((await listKeys(organization.apiKey.key)).body.apiKeys.map((entry) => entry.keyID)).toEqual([organization.apiKey.keyID]);
  });

  it("refuses a key creation by the leaked key that waited behind the protective rotation", async () => {
    const organization = await createTestOrganization(stack.service.url, "Late leak");
    const leaked = await createTestKey(stack.service.url, organization.apiKey.key, { name: "leaked" });
    const lock = await holdOrganizationRow(database, organization.organizationID);
    try {
      const protective = rotate(organization.apiKey.key, generateEnrollmentKeyPair().publicKey, true);
      await waitFor(async () => (await lock.blocked()) === 1);
      const creation = call(stack.service.url, "POST", "/v1/api-keys", { key: leaked.key, body: { name: "planted" } });
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      expect((await protective).status).toBe(204);
      expect(await creation).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect((await listKeys(organization.apiKey.key)).body.apiKeys.map((entry) => entry.keyID)).toEqual([organization.apiKey.keyID]);
  });
});
