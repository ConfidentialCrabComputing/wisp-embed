import { randomBytes } from "node:crypto";
import pg from "pg";
import {
  pendingKeyReadMessage,
  pendingKeyReadPath,
} from "@usewisp/embed-protocol/keyApproval";
import { memberDecisionPath } from "@usewisp/embed-protocol/onboarding";
import {
  passkeyListMessage,
  passkeyListPath,
  passkeysPath,
} from "@usewisp/embed-protocol/passkeys";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { call } from "../helpers/api.js";
import { signedFields, signedRequestLimits } from "../helpers/keyApproval.js";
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
} from "../helpers/passkeys.js";
import { createSoftAuthenticator } from "../helpers/softAuthenticator.js";
import type { Overrides } from "../helpers/softAuthenticator.js";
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

describe("signing with a passkey", () => {
  it("registers ES256 and EdDSA passkeys with the enrollment key, lists them, and lets them approve a Member", async () => {
    const organization = await linkedOrganization();
    const es256 = createSoftAuthenticator();
    const eddsa = createSoftAuthenticator({ algorithm: -8, synced: false });
    await registerTestPasskey(
      stack.service.url,
      organization,
      es256,
      "MacBook",
    );
    await registerTestPasskey(
      stack.service.url,
      organization,
      eddsa,
      "Security key",
    );
    const listed = await call<{
      passkeys: { credentialID: string; name: string; backedUp: boolean }[];
    }>(stack.service.url, "GET", passkeysPath, {
      key: organization.apiKey.key,
    });
    expect(
      listed.body.passkeys.map((passkey) => [
        passkey.credentialID,
        passkey.name,
        passkey.backedUp,
      ]),
    ).toEqual([
      [es256.credentialID, "MacBook", true],
      [eddsa.credentialID, "Security key", false],
    ]);
    expect(
      (
        await send(
          memberDecisionPath,
          passkeyMemberDecision(es256, organization),
        )
      ).status,
    ).toBe(204);
    expect(
      (
        await send(
          memberDecisionPath,
          passkeyMemberDecision(eddsa, organization),
        )
      ).status,
    ).toBe(204);
    const signedList = await send(
      passkeyListPath,
      signedFields(
        organization.enrollmentPrivateKey,
        organization,
        (organizationID, requestID, timestamp) =>
          passkeyListMessage(organizationID, requestID, timestamp),
      ),
    );
    expect(signedList.status).toBe(200);
    const { rows } = await database.query<{
      last_used_at: Date | null;
      counter: string;
    }>(
      "SELECT last_used_at, counter FROM organization_passkeys WHERE organization_id = $1 ORDER BY created_at",
      [organization.organizationID],
    );
    expect(rows.map((row) => [row.last_used_at !== null, row.counter])).toEqual(
      [
        [true, "0"],
        [true, "1"],
      ],
    );
  });

  it("reads a pending key with a passkey: the key routes accept it", async () => {
    const organization = await linkedOrganization();
    const authenticator = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, organization, authenticator);
    const keyID = "k".repeat(22);
    const read = {
      ...passkeySigned(
        authenticator,
        organization,
        (organizationID, requestID, timestamp) =>
          pendingKeyReadMessage(organizationID, requestID, timestamp, keyID),
      ),
      keyID,
    };
    expect(await send(pendingKeyReadPath, read)).toMatchObject({
      status: 404,
      body: { error: "apiKeyNotFound" },
    });
    const { passkey: _passkey, ...withoutSignature } = read;
    expect((await send(pendingKeyReadPath, withoutSignature)).status).toBe(400);
  });

  it("refuses an assertion with the wrong origin, RP ID, challenge, flags, cross-origin ceremony, user handle or bytes, with 401 and no 500", async () => {
    const organization = await linkedOrganization();
    const authenticator = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, organization, authenticator);
    const bad: Overrides[] = [
      { clientData: { origin: "https://evil.example" } },
      { rpID: "evil.example" },
      { clientData: { challenge: randomBytes(32).toString("base64url") } },
      { clientData: { type: "webauthn.create" } },
      { flags: 0x01 },
      { clientData: { crossOrigin: true } },
      { clientData: { topOrigin: "https://evil.example" } },
    ];
    for (const overrides of bad) {
      expect(
        await send(
          memberDecisionPath,
          passkeyMemberDecision(authenticator, organization, overrides),
        ),
      ).toMatchObject(unauthenticated);
    }
    const otherHandle = passkeyMemberDecision(authenticator, organization);
    (otherHandle.passkey as Record<string, unknown>).userHandle =
      Buffer.from("someone-else").toString("base64url");
    expect(await send(memberDecisionPath, otherHandle)).toMatchObject(
      unauthenticated,
    );
    const garbage = passkeyMemberDecision(authenticator, organization);
    (garbage.passkey as Record<string, unknown>).authenticatorData =
      randomBytes(40).toString("base64url");
    (garbage.passkey as Record<string, unknown>).signature =
      randomBytes(70).toString("base64url");
    expect(await send(memberDecisionPath, garbage)).toMatchObject(
      unauthenticated,
    );
  });

  it("accepts any counter from a synced passkey, and refuses a passkey whose backup eligibility changed", async () => {
    const organization = await linkedOrganization();
    const synced = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, organization, synced);
    for (const counter of [7, 1, 0]) {
      expect((await send(memberDecisionPath, passkeyMemberDecision(synced, organization, { counter }))).status, String(counter)).toBe(204);
    }
    const device = createSoftAuthenticator({ synced: false });
    await registerTestPasskey(stack.service.url, organization, device);
    expect(await send(memberDecisionPath, passkeyMemberDecision(device, organization, { flags: 0x01 | 0x04 | 0x08 }))).toMatchObject(unauthenticated);
    expect(await send(memberDecisionPath, passkeyMemberDecision(synced, organization, { flags: 0x01 | 0x04 }))).toMatchObject(unauthenticated);
  });

  it("refuses a passkey of another Organization, a replay, a counter that goes back and a tampered row", async () => {
    const organization = await linkedOrganization();
    const other = await linkedOrganization();
    const theirs = createSoftAuthenticator();
    await registerTestPasskey(stack.service.url, other, theirs);
    expect(
      await send(
        memberDecisionPath,
        passkeyMemberDecision(theirs, organization),
      ),
    ).toMatchObject(unauthenticated);
    const counting = createSoftAuthenticator({ synced: false });
    await registerTestPasskey(stack.service.url, organization, counting);
    const once = passkeyMemberDecision(counting, organization);
    expect((await send(memberDecisionPath, once)).status).toBe(204);
    expect(await send(memberDecisionPath, once)).toMatchObject(unauthenticated);
    expect(
      (
        await send(
          memberDecisionPath,
          passkeyMemberDecision(counting, organization),
        )
      ).status,
    ).toBe(204);
    expect(
      await send(
        memberDecisionPath,
        passkeyMemberDecision(counting, organization, { counter: 1 }),
      ),
    ).toMatchObject(unauthenticated);
    await database.query(
      "UPDATE organization_passkeys SET public_key = (SELECT public_key FROM organization_passkeys WHERE organization_id = $2) WHERE organization_id = $1",
      [organization.organizationID, other.organizationID],
    );
    expect(
      await send(
        memberDecisionPath,
        passkeyMemberDecision(counting, organization),
      ),
    ).toMatchObject(unauthenticated);
  });
});
