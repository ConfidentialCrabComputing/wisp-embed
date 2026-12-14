import { randomBytes } from "node:crypto";
import pg from "pg";
import { enrollmentRotationPath } from "@usewisp/embed-protocol/keyApproval";
import { memberDecisionPath } from "@usewisp/embed-protocol/onboarding";
import {
  passkeyRemovalMessage,
  passkeyRemovalPath,
  passkeysPath,
} from "@usewisp/embed-protocol/passkeys";
import { generateEnrollmentKeyPair } from "@usewisp/embed-server/enrollment";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "../helpers/api.js";
import {
  signedFields,
  signedRequestLimits,
  signedRotation,
} from "../helpers/keyApproval.js";
import {
  memberAuthConfig,
  startMemberIssuer,
} from "../helpers/memberTokens.js";
import type { MemberIssuer } from "../helpers/memberTokens.js";
import {
  linkedOrganization as linkedPasskeyOrganization,
  passkeyMemberDecision,
  passkeySigned,
  registerTestPasskey,
  signedRegistration,
} from "../helpers/passkeys.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";
import type { SoftAuthenticator } from "../helpers/softAuthenticator.js";
import { databaseURL, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const unauthenticated = { status: 401, body: { error: "unauthenticated" } };
let issuer: MemberIssuer;
let stack: Stack;
let database: pg.Pool;

beforeAll(async () => {
  issuer = await startMemberIssuer(
    `org_Passkeys${randomBytes(6).toString("hex")}`,
  );
  stack = await startStack({
    memberAuth: memberAuthConfig(issuer.jwksURL),
    channelLimits: signedRequestLimits,
  });
  database = new pg.Pool({ connectionString: databaseURL, max: 1 });
});

afterAll(async () => {
  await database.end();
  await stack.close();
  await issuer.close();
});

function linkedOrganization() {
  return linkedPasskeyOrganization(stack.service.url);
}

function send(path: string, body: Record<string, unknown>) {
  return call(stack.service.url, "POST", path, { body });
}

describe("managing passkeys", () => {
  it("lets only the enrollment key register, remove or list passkeys, and refuses a passkey on enrollment-only routes", async () => {
    const organization = await linkedOrganization();
    const authenticator = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, organization, authenticator);
    const intruder = generateEnrollmentKeyPair();
    expect(
      await send(
        passkeysPath,
        signedRegistration(
          intruder.privateKey,
          createSoftAuthenticator(),
          organization.organizationID,
        ),
      ),
    ).toMatchObject(unauthenticated);
    const asPasskey = {
      ...passkeySigned(
        authenticator,
        organization,
        (organizationID, requestID, timestamp) =>
          passkeyRemovalMessage(
            organizationID,
            requestID,
            timestamp,
            authenticator.credentialID,
          ),
      ),
      credentialID: authenticator.credentialID,
    };
    expect((await send(passkeyRemovalPath, asPasskey)).status).toBe(400);
    const rotation = signedRotation(
      organization.enrollmentPrivateKey,
      organization,
      {
        signer: "enrollment",
        enrollmentPublicKey: generateEnrollmentKeyPair().publicKey,
        revokeAllKeys: false,
      },
    );
    const { signature: _signature, ...unsigned } = rotation;
    expect(
      (
        await send(enrollmentRotationPath, {
          ...unsigned,
          passkey: asPasskey.passkey,
        })
      ).status,
    ).toBe(400);
    const removal = (credentialID: string) => ({
      ...signedFields(
        organization.enrollmentPrivateKey,
        organization,
        (organizationID, requestID, timestamp) =>
          passkeyRemovalMessage(
            organizationID,
            requestID,
            timestamp,
            credentialID,
          ),
      ),
      credentialID,
    });
    expect(
      (await send(passkeyRemovalPath, removal(authenticator.credentialID)))
        .status,
    ).toBe(204);
    expect(
      await send(
        memberDecisionPath,
        passkeyMemberDecision(authenticator, organization),
      ),
    ).toMatchObject(unauthenticated);
    expect(
      await send(passkeyRemovalPath, removal(authenticator.credentialID)),
    ).toMatchObject({ status: 404, body: { error: "passkeyNotFound" } });
  });

  it("checks each registration, and holds at most ten passkeys", async () => {
    const organization = await linkedOrganization();
    const register = (
      authenticator: SoftAuthenticator,
      options: Parameters<typeof signedRegistration>[3] = {},
    ) =>
      send(
        passkeysPath,
        signedRegistration(
          organization.enrollmentPrivateKey,
          authenticator,
          organization.organizationID,
          options,
        ),
      );
    const invalid = { status: 400, body: { error: "passkeyInvalid" } };
    expect(
      await register(createSoftAuthenticator(), { rpID: "evil.example" }),
    ).toMatchObject(invalid);
    expect(
      await register(createSoftAuthenticator(), { overrides: { flags: 0x01 } }),
    ).toMatchObject(invalid);
    expect(
      await register(createSoftAuthenticator(), {
        overrides: { clientData: { origin: "https://evil.example" } },
      }),
    ).toMatchObject(invalid);
    for (const clientData of [{ crossOrigin: true }, { topOrigin: "https://evil.example" }]) {
      expect(await register(createSoftAuthenticator(), { overrides: { clientData } })).toMatchObject(invalid);
    }
    const swapped = signedRegistration(
      organization.enrollmentPrivateKey,
      createSoftAuthenticator(),
      organization.organizationID,
    );
    const other = createSoftAuthenticator();
    expect(
      await send(passkeysPath, {
        ...swapped,
        credentialID: other.credentialID,
      }),
    ).toMatchObject(unauthenticated);
    expect(
      await register(createSoftAuthenticator(), {
        credentialID: other.credentialID,
      }),
    ).toMatchObject(invalid);
    const first = createSoftAuthenticator();
    expect(await register(first)).toMatchObject({
      status: 201,
      body: { credentialID: first.credentialID },
    });
    expect(await register(first)).toMatchObject({
      status: 409,
      body: { error: "passkeyInUse" },
    });
    const elsewhere = await linkedOrganization();
    expect(
      await send(passkeysPath, signedRegistration(elsewhere.enrollmentPrivateKey, first, elsewhere.organizationID)),
    ).toMatchObject({ status: 409, body: { error: "passkeyInUse" } });
    for (let count = 1; count < 10; count += 1) {
      expect((await register(createSoftAuthenticator())).status).toBe(201);
    }
    expect(await register(createSoftAuthenticator())).toMatchObject({
      status: 409,
      body: { error: "tooManyPasskeys" },
    });
  });

  it("removes every passkey on a recovery rotation, and registers a passkey on a pending Organization but refuses its signatures", async () => {
    const recovery = generateEnrollmentKeyPair();
    const organization = await linkedOrganization();
    const authenticator = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, organization, authenticator);
    const setRecovery = signedRotation(
      organization.enrollmentPrivateKey,
      organization,
      {
        signer: "enrollment",
        enrollmentPublicKey: generateEnrollmentKeyPair().publicKey,
        recoveryPublicKey: recovery.publicKey,
        revokeAllKeys: false,
      },
    );
    expect((await send(enrollmentRotationPath, setRecovery)).status).toBe(204);
    expect(
      (
        await send(
          memberDecisionPath,
          passkeyMemberDecision(authenticator, organization),
        )
      ).status,
    ).toBe(204);
    const next = generateEnrollmentKeyPair();
    const recovered = signedRotation(recovery.privateKey, organization, {
      signer: "recovery",
      enrollmentPublicKey: next.publicKey,
      revokeAllKeys: false,
    });
    expect((await send(enrollmentRotationPath, recovered)).status).toBe(204);
    expect(
      await send(
        memberDecisionPath,
        passkeyMemberDecision(authenticator, organization),
      ),
    ).toMatchObject(unauthenticated);
    const { rows } = await database.query(
      "SELECT 1 FROM organization_passkeys WHERE organization_id = $1",
      [organization.organizationID],
    );
    expect(rows).toHaveLength(0);
    await database.query(
      "UPDATE organizations SET approved_at = NULL WHERE organization_id = $1",
      [organization.organizationID],
    );
    const pendingAuthenticator = createSoftAuthenticator();
    try {
      expect(
        (
          await send(
            passkeysPath,
            signedRegistration(
              next.privateKey,
              pendingAuthenticator,
              organization.organizationID,
            ),
          )
        ).status,
      ).toBe(201);
      expect(
        await send(
          memberDecisionPath,
          passkeyMemberDecision(pendingAuthenticator, organization),
        ),
      ).toMatchObject({
        status: 403,
        body: { error: "organizationPendingApproval" },
      });
    } finally {
      await database.query(
        "UPDATE organizations SET approved_at = now() WHERE organization_id = $1",
        [organization.organizationID],
      );
    }
  });
});
