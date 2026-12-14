import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { memberDecisionMessage } from "@usewisp/embed-protocol/onboarding";
import {
  passkeyRegistrationMessage,
  passkeyUserID,
  passkeysPath,
} from "@usewisp/embed-protocol/passkeys";
import type { Overrides, SoftAuthenticator } from "./softAuthenticator.js";
import { call, createTestOrganization } from "./api.js";
import type { TestOrganization } from "./api.js";
import type { SignedAs } from "./keyApproval.js";
import { consoleOrigin } from "./memberTokens.js";

export const passkeyRPID = "console.example";

export function passkeyUserHandle(organizationID: string): string {
  return Buffer.from(passkeyUserID(organizationID)).toString("base64url");
}

export function passkeySigned(
  authenticator: SoftAuthenticator,
  as: SignedAs,
  message: (
    organizationID: string,
    requestID: Bytes,
    timestamp: number,
  ) => Bytes,
  overrides: Overrides = {},
): {
  organizationID: string;
  requestID: string;
  timestamp: number;
  passkey: Record<string, unknown>;
} {
  const requestID = randomBytes(32);
  const timestamp = as.timestamp ?? Math.floor(Date.now() / 1000);
  const signed = message(
    as.signedOrganizationID ?? as.organizationID,
    Uint8Array.from(requestID),
    timestamp,
  );
  const challenge = createHash("sha256").update(signed).digest();
  return {
    organizationID: as.organizationID,
    requestID: requestID.toString("base64url"),
    timestamp,
    passkey: authenticator.assert(
      {
        challenge,
        rpID: passkeyRPID,
        origin: consoleOrigin,
        userHandle: passkeyUserHandle(as.organizationID),
      },
      overrides,
    ),
  };
}

export function signedRegistration(
  privateKey: string,
  authenticator: SoftAuthenticator,
  organizationID: string,
  options: {
    name?: string;
    overrides?: Overrides;
    rpID?: string;
    credentialID?: string;
  } = {},
): Record<string, unknown> {
  const requestID = randomBytes(32);
  const timestamp = Math.floor(Date.now() / 1000);
  const registration = authenticator.register(
    {
      challenge: requestID,
      rpID: options.rpID ?? passkeyRPID,
      origin: consoleOrigin,
    },
    options.overrides,
  );
  const fields = {
    name: options.name ?? "Laptop",
    ...registration,
    credentialID: options.credentialID ?? registration.credentialID,
  };
  const message = passkeyRegistrationMessage(
    organizationID,
    Uint8Array.from(requestID),
    timestamp,
    fields,
  );
  return {
    organizationID,
    requestID: requestID.toString("base64url"),
    timestamp,
    signature: sign(null, message, createPrivateKey(privateKey)).toString(
      "base64url",
    ),
    ...fields,
  };
}

export async function registerTestPasskey(
  serviceURL: string,
  organization: { organizationID: string; enrollmentPrivateKey: string },
  authenticator: SoftAuthenticator,
  name?: string,
): Promise<void> {
  const answer = await call(serviceURL, "POST", passkeysPath, {
    body: signedRegistration(
      organization.enrollmentPrivateKey,
      authenticator,
      organization.organizationID,
      { name },
    ),
  });
  if (answer.status !== 201) {
    throw new Error(
      `Registering a passkey answered ${answer.status} ${JSON.stringify(answer.body)}`,
    );
  }
}

export async function linkedOrganization(
  serviceURL: string,
): Promise<TestOrganization> {
  return createTestOrganization(
    serviceURL,
    "Passkeys",
    `org_P${randomBytes(8).toString("hex")}`,
  );
}

export function passkeyMemberDecision(
  authenticator: SoftAuthenticator,
  organization: { organizationID: string },
  overrides: Overrides = {},
): Record<string, unknown> {
  const decision = {
    memberUserID: `user_${randomBytes(6).toString("hex")}`,
    decision: "approve" as const,
  };
  const fields = passkeySigned(
    authenticator,
    organization,
    (organizationID, requestID, timestamp) =>
      memberDecisionMessage(organizationID, requestID, timestamp, decision),
    overrides,
  );
  return { ...fields, ...decision };
}
