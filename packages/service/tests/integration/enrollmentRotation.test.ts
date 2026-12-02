import { randomBytes } from "node:crypto";
import {
  enrollmentPath,
  enrollmentPublicKeyPath,
} from "@usewisp/embed-protocol/enrollment";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import type { PendingKey } from "@usewisp/embed-protocol/keyApproval";
import {
  enroll,
  generateEnrollmentKeyPair,
} from "@usewisp/embed-server/enrollment";
import {
  approvePendingKey,
  readPendingKey,
  rotateEnrollmentKey,
} from "@usewisp/embed-server/keyApproval";
import type { RotationChange } from "@usewisp/embed-server/keyApproval";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  call,
  createTestKey,
  createTestOrganization,
  operatorToken,
} from "../helpers/api.js";
import type { TestOrganization } from "../helpers/api.js";
import {
  enrollmentKeyRow,
  setEnrollmentKeyRow,
  signedEnrollment,
} from "../helpers/enrollment.js";
import { signedRequestLimits, signedRotation, signerOptions } from "../helpers/keyApproval.js";
import {
  consoleOrigin,
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import { holdOrganizationRow } from "../helpers/rowLock.js";
import { databaseURL, startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

interface Owned {
  organization: TestOrganization;
  clerkID: string;
}

const database = new pg.Pool({ connectionString: databaseURL, max: 3 });
const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
let issuer: MemberIssuer;
let stack: Stack;

beforeAll(async () => {
  issuer = await startMemberIssuer();
  stack = await startStack({ memberAuth: memberAuthConfig(issuer.jwksURL), channelLimits: signedRequestLimits });
});

afterAll(async () => {
  await stack.close();
  await issuer.close();
  await database.end();
});

async function owned(name: string): Promise<Owned> {
  const organization = await createTestOrganization(stack.service.url, name);
  const clerkID = `org_Rotation${randomBytes(6).toString("hex")}`;
  const linked = await call(
    stack.service.url,
    "PUT",
    `/v1/operator/organizations/${organization.organizationID}/clerk-organization`,
    { operator: operatorToken, body: { clerkOrganizationID: clerkID } },
  );
  expect(linked.status).toBe(204);
  return { organization, clerkID };
}

function signer(
  { organization }: Owned,
  privateKey = organization.enrollmentPrivateKey,
) {
  return signerOptions(
    stack.service.url,
    organization.organizationID,
    privateKey,
  );
}

function enrollAs(
  { organization }: Owned,
  privateKey = organization.enrollmentPrivateKey,
) {
  return enroll({
    serviceURL: stack.service.url,
    organizationID: organization.organizationID,
    privateKey,
    verification: "off",
  });
}

async function requestKey(target: Owned, name: string): Promise<PendingKey> {
  const answer = await call<{ keyID: string }>(
    stack.service.url,
    "POST",
    "/v1/api-keys",
    {
      key: await issuer.sign({ o: { id: target.clerkID } }),
      origin: consoleOrigin,
      body: { name },
    },
  );
  expect(answer.status).toBe(202);
  return readPendingKey(signer(target), answer.body.keyID);
}

function rotation(
  enrollmentPublicKey: string,
  change: Partial<RotationChange> = {},
): RotationChange {
  return {
    signer: "enrollment",
    enrollmentPublicKey,
    revokeAllKeys: false,
    ...change,
  };
}

function postRotation(body: unknown, key?: string) {
  return call(stack.service.url, "POST", enrollmentRotationPath, { body, key });
}

async function keyIDs({ organization }: Owned): Promise<string[]> {
  const { rows } = await database.query<{ key_id: string }>(
    "SELECT key_id FROM api_keys WHERE organization_id = $1",
    [organization.organizationID],
  );
  return rows.map((row) => row.key_id);
}

const refused = (httpStatus: number) => ({
  failure: { failure: "refused", httpStatus },
});

describe("enrollment key rotation", () => {
  it("lets the enrollment key replace itself, after which only the new private key reads, approves and enrolls", async () => {
    const target = await owned("Rotated");
    const pending = await requestKey(target, "approved-after-rotation");
    const replacement = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(signer(target), rotation(replacement.publicKey));
    await expect(
      readPendingKey(signer(target), pending.keyID),
    ).rejects.toMatchObject(refused(401));
    await expect(
      approvePendingKey(signer(target), pending),
    ).rejects.toMatchObject(refused(401));
    await expect(enrollAs(target)).rejects.toMatchObject(refused(401));
    await expect(
      rotateEnrollmentKey(
        signer(target),
        rotation(generateEnrollmentKeyPair().publicKey),
      ),
    ).rejects.toMatchObject(refused(401));
    const approved = await approvePendingKey(
      signer(target, replacement.privateKey),
      pending,
    );
    expect(
      (
        await call(stack.service.url, "GET", "/v1/assistants", {
          key: approved.key,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(stack.service.url, "GET", "/v1/assistants", {
          key: target.organization.apiKey.key,
        })
      ).status,
    ).toBe(200);
    expect(
      (await enrollAs(target, replacement.privateKey)).organizationID,
    ).toBe(target.organization.organizationID);
  });

  it("deletes every active and pending key with revokeAllKeys, in the same transaction", async () => {
    const target = await owned("Revoked all");
    const created = await createTestKey(
      stack.service.url,
      target.organization.apiKey.key,
      { name: "created" },
    );
    await requestKey(target, "pending");
    expect(await keyIDs(target)).toHaveLength(3);
    const replacement = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(
      signer(target),
      rotation(replacement.publicKey, { revokeAllKeys: true }),
    );
    expect(await keyIDs(target)).toEqual([]);
    for (const key of [target.organization.apiKey.key, created.key]) {
      expect(
        await call(stack.service.url, "GET", "/v1/assistants", { key }),
      ).toMatchObject(unauthenticated);
    }
    expect(
      (await enrollAs(target, replacement.privateKey)).organizationID,
    ).toBe(target.organization.organizationID);
  });

  it("refuses a replayed rotation, another Organization's signature and a malformed key, and changes nothing", async () => {
    const target = await owned("Guarded");
    const other = await owned("Other");
    const { organizationID } = target.organization;
    const replacement = generateEnrollmentKeyPair().publicKey;
    const before = await enrollmentKeyRow(database, organizationID);
    expect(
      await postRotation(
        signedRotation(
          other.organization.enrollmentPrivateKey,
          { organizationID },
          rotation(replacement),
        ),
      ),
    ).toMatchObject(unauthenticated);
    expect(
      await postRotation(
        signedRotation(
          target.organization.enrollmentPrivateKey,
          {
            organizationID,
            signedOrganizationID: other.organization.organizationID,
          },
          rotation(replacement),
        ),
      ),
    ).toMatchObject(unauthenticated);
    const invalidKeys = [
      Buffer.alloc(32, 255).toString("base64url"),
      Buffer.alloc(32).toString("base64url"),
    ];
    for (const invalid of invalidKeys) {
      for (const change of [
        rotation(invalid),
        rotation(replacement, { recoveryPublicKey: invalid }),
      ]) {
        expect(
          await postRotation(
            signedRotation(
              target.organization.enrollmentPrivateKey,
              { organizationID },
              change,
            ),
          ),
        ).toMatchObject({ status: 400, body: { error: "invalidRequest" } });
      }
    }
    expect(
      await postRotation({
        ...signedRotation(
          target.organization.enrollmentPrivateKey,
          { organizationID },
          rotation(replacement),
        ),
        enrollmentPublicKey: replacement.slice(2),
      }),
    ).toMatchObject({ status: 400 });
    expect(await enrollmentKeyRow(database, organizationID)).toEqual(before);
    const kept = signedRotation(target.organization.enrollmentPrivateKey, { organizationID }, rotation(before.publicKey.toString("base64url")));
    expect((await postRotation(kept)).status).toBe(204);
    expect(await postRotation(kept)).toMatchObject({ status: 409, body: { error: "requestReplayed" } });
    const replaced = signedRotation(target.organization.enrollmentPrivateKey, { organizationID }, rotation(replacement));
    expect((await postRotation(replaced)).status).toBe(204);
    expect(await postRotation(replaced)).toMatchObject(unauthenticated);
  });

  it("cannot be done with an API key, a Member token or the operator token", async () => {
    const target = await owned("Credentials");
    const replacement = generateEnrollmentKeyPair().publicKey;
    const unsigned = {
      ...signedRotation(
        target.organization.enrollmentPrivateKey,
        { organizationID: target.organization.organizationID },
        rotation(replacement),
      ),
      signature: randomBytes(64).toString("base64url"),
    };
    const before = await enrollmentKeyRow(
      database,
      target.organization.organizationID,
    );
    const credentials = [
      { key: target.organization.apiKey.key },
      {
        key: await issuer.sign({ o: { id: target.clerkID } }),
        origin: consoleOrigin,
      },
      { operator: operatorToken },
    ];
    for (const credential of credentials) {
      expect(
        await call(stack.service.url, "POST", enrollmentRotationPath, {
          ...credential,
          body: unsigned,
        }),
      ).toMatchObject(unauthenticated);
      expect(
        (
          await call(stack.service.url, "PUT", enrollmentPublicKeyPath, {
            ...credential,
            body: { enrollmentPublicKey: replacement },
          })
        ).status,
      ).toBe(404);
    }
    expect(
      await enrollmentKeyRow(database, target.organization.organizationID),
    ).toEqual(before);
  });

  it("is seen by an old-key enrollment that waited on the Organization row while the rotation committed", async () => {
    const target = await owned("Raced");
    const replacement = generateEnrollmentKeyPair();
    const lock = await holdOrganizationRow(
      database,
      target.organization.organizationID,
    );
    try {
      const rotated = rotateEnrollmentKey(
        signer(target),
        rotation(replacement.publicKey),
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      const oldKeyEnrollment = call(stack.service.url, "POST", enrollmentPath, {
        body: signedEnrollment(target.organization.enrollmentPrivateKey, {
          organizationID: target.organization.organizationID,
        }),
      });
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      await rotated;
      expect(await oldKeyEnrollment).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
  });

  it("is undone by restoring an earlier key and binding, which re-enables the former private key: the documented rollback limit", async () => {
    const target = await owned("Rolled back");
    const before = await enrollmentKeyRow(
      database,
      target.organization.organizationID,
    );
    await rotateEnrollmentKey(
      signer(target),
      rotation(generateEnrollmentKeyPair().publicKey),
    );
    await setEnrollmentKeyRow(
      database,
      target.organization.organizationID,
      before,
    );
    expect((await enrollAs(target)).organizationID).toBe(
      target.organization.organizationID,
    );
  });
});

describe("the recovery key", () => {
  it("is set once by the enrollment key, then only the recovery key replaces it", async () => {
    const target = await owned("Recovery");
    const recovery = generateEnrollmentKeyPair();
    await expect(
      rotateEnrollmentKey(
        signer(target, recovery.privateKey),
        rotation(generateEnrollmentKeyPair().publicKey, { signer: "recovery" }),
      ),
    ).rejects.toMatchObject(refused(401));
    const enrollment = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(
      signer(target),
      rotation(enrollment.publicKey, { recoveryPublicKey: recovery.publicKey }),
    );
    const stolen = generateEnrollmentKeyPair();
    await expect(
      rotateEnrollmentKey(
        signer(target, enrollment.privateKey),
        rotation(stolen.publicKey, { recoveryPublicKey: stolen.publicKey }),
      ),
    ).rejects.toMatchObject({
      failure: { httpStatus: 403, error: "recoveryKeyLocked" },
    });
    const { rows } = await database.query<{ recovery: Buffer }>(
      "SELECT recovery_public_key AS recovery FROM organizations WHERE organization_id = $1",
      [target.organization.organizationID],
    );
    expect(rows[0]?.recovery.toString("base64url")).toBe(recovery.publicKey);
    await expect(enrollAs(target, stolen.privateKey)).rejects.toMatchObject(
      refused(401),
    );
    expect((await enrollAs(target, enrollment.privateKey)).organizationID).toBe(
      target.organization.organizationID,
    );
  });

  it("replaces a lost enrollment key and itself, and the replaced keys stop working", async () => {
    const target = await owned("Recovered");
    const recovery = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(
      signer(target),
      rotation(
        generateEnrollmentKeyPair().publicKey,
        { recoveryPublicKey: recovery.publicKey },
      ),
    );
    const enrollment = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(
      signer(target, recovery.privateKey),
      rotation(enrollment.publicKey, { signer: "recovery" }),
    );
    expect((await enrollAs(target, enrollment.privateKey)).organizationID).toBe(
      target.organization.organizationID,
    );
    const nextRecovery = generateEnrollmentKeyPair();
    const nextEnrollment = generateEnrollmentKeyPair();
    await rotateEnrollmentKey(
      signer(target, recovery.privateKey),
      rotation(nextEnrollment.publicKey, {
        signer: "recovery",
        recoveryPublicKey: nextRecovery.publicKey,
        revokeAllKeys: true,
      }),
    );
    expect(await keyIDs(target)).toEqual([]);
    await expect(enrollAs(target, enrollment.privateKey)).rejects.toMatchObject(
      refused(401),
    );
    await expect(
      rotateEnrollmentKey(
        signer(target, recovery.privateKey),
        rotation(generateEnrollmentKeyPair().publicKey, { signer: "recovery" }),
      ),
    ).rejects.toMatchObject(refused(401));
    await expect(
      rotateEnrollmentKey(
        signer(target, nextEnrollment.privateKey),
        rotation(nextEnrollment.publicKey, { signer: "recovery" }),
      ),
    ).rejects.toMatchObject(refused(401));
    await rotateEnrollmentKey(
      signer(target, nextRecovery.privateKey),
      rotation(generateEnrollmentKeyPair().publicKey, { signer: "recovery" }),
    );
  });
});

describe("an approval racing a rotation that revokes every key", () => {
  it("leaves no active key when the approval ran first", async () => {
    const target = await owned("Approval first");
    const pending = await requestKey(target, "raced-first");
    const lock = await holdOrganizationRow(
      database,
      target.organization.organizationID,
    );
    try {
      const approval = approvePendingKey(signer(target), pending);
      await waitFor(async () => (await lock.blocked()) === 1);
      const rotated = rotateEnrollmentKey(
        signer(target),
        rotation(generateEnrollmentKeyPair().publicKey, {
          revokeAllKeys: true,
        }),
      );
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      const approved = await approval;
      await rotated;
      expect(
        await call(stack.service.url, "GET", "/v1/assistants", {
          key: approved.key,
        }),
      ).toMatchObject(unauthenticated);
    } finally {
      await lock.release();
    }
    expect(await keyIDs(target)).toEqual([]);
  });

  it("refuses the approval signed by the replaced key when the rotation ran first", async () => {
    const target = await owned("Rotation first");
    const pending = await requestKey(target, "raced-second");
    const lock = await holdOrganizationRow(
      database,
      target.organization.organizationID,
    );
    try {
      const rotated = rotateEnrollmentKey(
        signer(target),
        rotation(generateEnrollmentKeyPair().publicKey, {
          revokeAllKeys: true,
        }),
      );
      await waitFor(async () => (await lock.blocked()) === 1);
      const approval = approvePendingKey(signer(target), pending);
      await waitFor(async () => (await lock.blocked()) === 2);
      await lock.commit();
      await rotated;
      await expect(approval).rejects.toMatchObject(refused(401));
    } finally {
      await lock.release();
    }
    expect(await keyIDs(target)).toEqual([]);
  });
});
