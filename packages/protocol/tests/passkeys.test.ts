import { describe, expect, it } from "vitest";
import { enrollmentRotationRequestSchema, keyDecisionRequestSchema, pendingKeyReadRequestSchema } from "../src/keyApproval.js";
import { consoleLinkRequestSchema, memberDecisionRequestSchema } from "../src/onboarding.js";
import {
  passkeyChallengeText,
  passkeyListMessage,
  passkeyRegistrationMessage,
  passkeyRegistrationRequestSchema,
  passkeyRemovalMessage,
} from "../src/passkeys.js";

function b64u(length: number, fill: string): string {
  return Buffer.alloc(length, fill).toString("base64url");
}

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const base = { organizationID, requestID: b64u(32, "r"), timestamp: 1_764_000_000 };
const signature = b64u(64, "s");
const passkey = {
  credentialID: b64u(16, "c"),
  authenticatorData: b64u(37, "a"),
  clientDataJSON: b64u(30, "j"),
  signature: b64u(72, "g"),
};
const requestID = new Uint8Array(32);

describe("requests that a passkey may sign", () => {
  it("take exactly one of the Ed25519 signature and the passkey assertion", () => {
    const read = { ...base, keyID: "k".repeat(22) };
    expect(pendingKeyReadRequestSchema.safeParse({ ...read, signature }).success).toBe(true);
    expect(pendingKeyReadRequestSchema.safeParse({ ...read, passkey }).success).toBe(true);
    expect(pendingKeyReadRequestSchema.safeParse({ ...read, signature, passkey }).success).toBe(false);
    expect(pendingKeyReadRequestSchema.safeParse(read).success).toBe(false);
    const decision = { ...read, decision: "approve", name: "web", assistantIDs: null, passkey };
    expect(keyDecisionRequestSchema.safeParse(decision).success).toBe(true);
    expect(consoleLinkRequestSchema.safeParse({ ...base, clerkOrganizationID: "org_A", memberUserID: "user_A", passkey }).success).toBe(true);
    expect(memberDecisionRequestSchema.safeParse({ ...base, memberUserID: "user_A", decision: "approve", passkey }).success).toBe(true);
  });

  it("bound each assertion field, and keep the rotation to Ed25519 signatures", () => {
    const read = { ...base, keyID: "k".repeat(22) };
    for (const change of [
      { credentialID: b64u(15, "c") },
      { authenticatorData: b64u(30, "a") },
      { signature: b64u(60, "g") },
      { clientDataJSON: b64u(2250, "j") },
      { userHandle: b64u(68, "u") },
      { extra: "x" },
    ]) {
      expect(pendingKeyReadRequestSchema.safeParse({ ...read, passkey: { ...passkey, ...change } }).success, JSON.stringify(change)).toBe(false);
    }
    const rotation = { ...base, signer: "enrollment", enrollmentPublicKey: b64u(32, "e"), revokeAllKeys: false };
    expect(enrollmentRotationRequestSchema.safeParse({ ...rotation, signature }).success).toBe(true);
    expect(enrollmentRotationRequestSchema.safeParse({ ...rotation, passkey }).success).toBe(false);
  });
});

describe("passkey messages", () => {
  it("separate each purpose and bind every registration field", async () => {
    const registration = { name: "MacBook", credentialID: passkey.credentialID, attestationObject: b64u(30, "o"), clientDataJSON: passkey.clientDataJSON, transports: ["usb", "internal"] as ("usb" | "internal")[] };
    const signed = passkeyRegistrationMessage(organizationID, requestID, 1, registration);
    for (const change of [{ name: "Other" }, { credentialID: b64u(16, "d") }, { attestationObject: b64u(30, "p") }, { clientDataJSON: b64u(30, "k") }, { transports: ["usb" as const] }]) {
      expect(passkeyRegistrationMessage(organizationID, requestID, 1, { ...registration, ...change }), JSON.stringify(change)).not.toEqual(signed);
    }
    expect(passkeyRegistrationMessage(organizationID, requestID, 1, { ...registration, transports: ["internal", "usb"] })).toEqual(signed);
    expect(passkeyRemovalMessage(organizationID, requestID, 1, "")).not.toEqual(passkeyListMessage(organizationID, requestID, 1));
    expect(await passkeyChallengeText(signed)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(passkeyRegistrationRequestSchema.safeParse({ ...base, signature, ...registration, transports: ["cable"] }).success).toBe(false);
  });
});
