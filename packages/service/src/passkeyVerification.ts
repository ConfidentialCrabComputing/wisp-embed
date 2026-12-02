import { timingSafeEqual } from "node:crypto";
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AuthenticatorTransport } from "@simplewebauthn/server";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import type { PasskeyAssertion } from "@usewisp/embed-protocol/enrollment";
import {
  passkeyAlgorithms,
  passkeyChallengeText,
  passkeyUserID,
} from "@usewisp/embed-protocol/passkeys";
import type { PasskeyRegistrationRequest } from "@usewisp/embed-protocol/passkeys";
import type { Queryable } from "./database.js";
import { passkeyBinding, readPasskey } from "./passkeyStore.js";
import type {
  NewPasskey,
  PasskeyRow,
  PasskeySettings,
} from "./passkeyStore.js";

export interface VerifiedPasskey {
  credentialID: Buffer;
  publicKey: Buffer;
  counter: number;
  backedUp: boolean;
}

async function withoutThrowing<T>(
  work: () => Promise<T | undefined>,
): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    return undefined;
  }
}

function storedCounter(row: PasskeyRow): number {
  if (row.backup_eligible) {
    return 0;
  }
  return Number(row.counter);
}

function sameOriginCeremony(clientDataJSON: string): boolean {
  try {
    const clientData: unknown = JSON.parse(
      Buffer.from(clientDataJSON, "base64url").toString("utf8"),
    );
    if (typeof clientData !== "object" || clientData === null) {
      return false;
    }
    return (
      !("topOrigin" in clientData) &&
      (!("crossOrigin" in clientData) || clientData.crossOrigin === false)
    );
  } catch {
    return false;
  }
}

function bound(
  settings: PasskeySettings,
  organizationID: string,
  credentialID: Buffer,
  row: PasskeyRow,
): boolean {
  const expected = passkeyBinding(
    settings,
    organizationID,
    credentialID,
    row.public_key,
  );
  return (
    row.binding.length === expected.length &&
    timingSafeEqual(row.binding, expected)
  );
}

/*
 * Checks a WebAuthn assertion over the request message: the challenge is the
 * SHA-256 of the message, the origin and RP ID are the configured ones, user
 * presence and user verification are required, a cross-origin ceremony is
 * refused, and the user handle, when present, names this Organization. The
 * credential must be bound to this Organization, and its backup eligibility
 * must be the one it registered with. A synced (backup-eligible) passkey may
 * report any counter; a passkey on one device must count up. A credential ID
 * is random, so a missing row tells nothing about which Organizations exist.
 * Any parse or verification error gives undefined.
 */
export async function verifyPasskeyRequest(
  db: Queryable,
  settings: PasskeySettings,
  organizationID: string,
  assertion: PasskeyAssertion,
  message: Bytes,
): Promise<VerifiedPasskey | undefined> {
  const credentialID = Buffer.from(assertion.credentialID, "base64url");
  const row = await readPasskey(db, organizationID, credentialID);
  if (
    !row ||
    !bound(settings, organizationID, credentialID, row) ||
    !sameOriginCeremony(assertion.clientDataJSON)
  ) {
    return undefined;
  }
  const userHandle = Buffer.from(passkeyUserID(organizationID)).toString(
    "base64url",
  );
  if (
    assertion.userHandle !== undefined &&
    assertion.userHandle !== userHandle
  ) {
    return undefined;
  }
  return withoutThrowing(async () => {
    const result = await verifyAuthenticationResponse({
      response: {
        id: assertion.credentialID,
        rawId: assertion.credentialID,
        type: "public-key",
        response: {
          authenticatorData: assertion.authenticatorData,
          clientDataJSON: assertion.clientDataJSON,
          signature: assertion.signature,
          userHandle: assertion.userHandle,
        },
        clientExtensionResults: {},
      },
      expectedChallenge: await passkeyChallengeText(message),
      expectedOrigin: settings.origins,
      expectedRPID: settings.rpID,
      expectedType: "webauthn.get",
      credential: {
        id: assertion.credentialID,
        publicKey: new Uint8Array(row.public_key),
        counter: storedCounter(row),
      },
      requireUserVerification: true,
    });
    const backupEligible = result.authenticationInfo.credentialDeviceType === "multiDevice";
    if (!result.verified || backupEligible !== row.backup_eligible) {
      return undefined;
    }
    return {
      credentialID,
      publicKey: row.public_key,
      counter: result.authenticationInfo.newCounter,
      backedUp: result.authenticationInfo.credentialBackedUp,
    };
  });
}

export async function passkeyStillValid(
  db: Queryable,
  settings: PasskeySettings,
  organizationID: string,
  verified: VerifiedPasskey,
): Promise<boolean> {
  const row = await readPasskey(db, organizationID, verified.credentialID);
  if (
    !row ||
    !row.public_key.equals(verified.publicKey) ||
    !bound(settings, organizationID, verified.credentialID, row)
  ) {
    return false;
  }
  const stored = storedCounter(row);
  return !((verified.counter > 0 || stored > 0) && verified.counter <= stored);
}

/*
 * Checks a registration ceremony whose challenge is the request ID. The
 * credential ID, COSE public key, counter and backup state come from the
 * verified attestation, never from fields the page chose; only ES256 and
 * EdDSA keys are accepted. Any error gives undefined.
 */
export async function verifyPasskeyRegistration(
  settings: PasskeySettings,
  request: PasskeyRegistrationRequest,
): Promise<NewPasskey | undefined> {
  if (!sameOriginCeremony(request.clientDataJSON)) {
    return undefined;
  }
  const transports: AuthenticatorTransport[] = request.transports;
  return withoutThrowing(async () => {
    const result = await verifyRegistrationResponse({
      response: {
        id: request.credentialID,
        rawId: request.credentialID,
        type: "public-key",
        response: {
          attestationObject: request.attestationObject,
          clientDataJSON: request.clientDataJSON,
          transports,
        },
        clientExtensionResults: {},
      },
      expectedChallenge: request.requestID,
      expectedOrigin: settings.origins,
      expectedRPID: settings.rpID,
      expectedType: "webauthn.create",
      requireUserVerification: true,
      supportedAlgorithmIDs: passkeyAlgorithms,
    });
    if (
      !result.verified ||
      result.registrationInfo.credential.id !== request.credentialID
    ) {
      return undefined;
    }
    const info = result.registrationInfo;
    return {
      credentialID: Buffer.from(info.credential.id, "base64url"),
      publicKey: Buffer.from(info.credential.publicKey),
      name: request.name,
      transports: request.transports,
      backupEligible: info.credentialDeviceType === "multiDevice",
      backedUp: info.credentialBackedUp,
      counter: info.credential.counter,
    };
  });
}
