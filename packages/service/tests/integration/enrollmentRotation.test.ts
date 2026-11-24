import { enrollmentPath, enrollmentPublicKeyPath } from "@wisp-embed/protocol/enrollment";
import { enroll, generateEnrollmentKeyPair } from "@wisp-embed/server/enrollment";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call, createTestKey, createTestOrganization, operatorToken } from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import { enrollmentKeyRow, setEnrollmentKeyRow, signedEnrollment } from "../helpers/enrollment.js";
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

function post(body: unknown, key?: string) {
  return call(stack.service.url, "POST", enrollmentPath, { body, key });
}

function enrollAs(organization: TestOrganization, privateKey = organization.enrollmentPrivateKey) {
  return enroll({ serviceURL: stack.service.url, organizationID: organization.organizationID, privateKey, verification: "off" });
}

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };

describe("enrollment public key rotation", () => {
  it("lets a full-access key replace the key, after which only the new private key enrolls", async () => {
    const organization = await createTestOrganization(stack.service.url, "Rotated");
    const replacement = generateEnrollmentKeyPair();
    expect(
      (
        await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
          key: organization.apiKey.key,
          body: { enrollmentPublicKey: replacement.publicKey },
        })
      ).status,
    ).toBe(204);
    await expect(enrollAs(organization)).rejects.toMatchObject({
      failure: { failure: "refused", httpStatus: 401 },
    });
    expect((await enrollAs(organization, replacement.privateKey)).organizationID).toBe(organization.organizationID);
  });

  it("refuses a restricted key, no credential and a malformed key", async () => {
    const organization = await createTestOrganization(stack.service.url, "Guarded");
    const enrollmentPublicKey = generateEnrollmentKeyPair().publicKey;
    const assistant = await call<{ assistantID: string }>(stack.service.url, "POST", "/v1/assistants", {
      key: organization.apiKey.key,
      body: { ...stack.assistant.document, name: "guarded" },
    });
    const restricted = await createTestKey(stack.service.url, organization.apiKey.key, { name: "restricted", assistantIDs: [assistant.body.assistantID] });
    expect(
      await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
        key: restricted.key,
        body: { enrollmentPublicKey },
      }),
    ).toMatchObject({ status: 403, body: { error: "forbidden" } });
    expect(
      await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
        body: { enrollmentPublicKey },
      }),
    ).toMatchObject(unauthenticated);
    expect(
      await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
        operator: operatorToken,
        body: { enrollmentPublicKey },
      }),
    ).toMatchObject(unauthenticated);
    expect(
      await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
        key: organization.apiKey.key,
        body: { enrollmentPublicKey: enrollmentPublicKey.slice(2) },
      }),
    ).toMatchObject({
      status: 400,
      body: {
        error: "invalidRequest",
        issues: [{ path: "enrollmentPublicKey" }],
      },
    });
    expect((await enrollAs(organization)).organizationID).toBe(organization.organizationID);
  });

  it("is seen by an old-key enrollment that waited on the Organization row while the rotation committed", async () => {
    const organization = await createTestOrganization(stack.service.url, "Raced");
    const replacement = generateEnrollmentKeyPair();
    const holder = await database.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM organizations WHERE organization_id = $1 FOR UPDATE", [organization.organizationID]);
      const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const blocked = async () =>
        (
          await database.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM pg_stat_activity waiting
                WHERE $1 = ANY(pg_blocking_pids(waiting.pid))
                   OR EXISTS (SELECT 1 FROM pg_stat_activity first WHERE $1 = ANY(pg_blocking_pids(first.pid)) AND first.pid = ANY(pg_blocking_pids(waiting.pid)))`,
            [rows[0]?.pid],
          )
        ).rows[0]?.count;
      const rotation = call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
        key: organization.apiKey.key,
        body: { enrollmentPublicKey: replacement.publicKey },
      });
      await waitFor(async () => (await blocked()) === 1);
      const oldKeyEnrollment = post(
        signedEnrollment(organization.enrollmentPrivateKey, {
          organizationID: organization.organizationID,
        }),
      );
      await waitFor(async () => (await blocked()) === 2);
      await holder.query("COMMIT");
      expect((await rotation).status).toBe(204);
      expect(await oldKeyEnrollment).toMatchObject(unauthenticated);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
  });

  it("is undone by restoring an earlier key and binding, which re-enables the former private key: the documented rollback limit", async () => {
    const organization = await createTestOrganization(stack.service.url, "Rolled back");
    const before = await enrollmentKeyRow(database, organization.organizationID);
    expect(
      (
        await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
          key: organization.apiKey.key,
          body: { enrollmentPublicKey: generateEnrollmentKeyPair().publicKey },
        })
      ).status,
    ).toBe(204);
    await setEnrollmentKeyRow(database, organization.organizationID, { publicKey: before.publicKey, binding: before.binding });
    expect((await enrollAs(organization)).organizationID).toBe(organization.organizationID);
  });
});
