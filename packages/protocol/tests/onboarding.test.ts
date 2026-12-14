import { describe, expect, it } from "vitest";
import { utf8 } from "../src/channelBytes.js";
import { enrollmentRotationMessage, keyDecisionMessage } from "../src/keyApproval.js";
import {
  apiKeyOf,
  consoleLinkMessage,
  consoleLinkRequestSchema,
  fingerprintOf,
  memberDecisionMessage,
  organizationRequestMessage,
  organizationRequestSchema,
} from "../src/onboarding.js";

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const requestID = new Uint8Array(32).fill(3);
const key = "A".repeat(43);

function hex(message: Uint8Array): string {
  return Buffer.from(message).toString("hex");
}

describe("the onboarding messages", () => {
  it("give every signed action its own purpose", () => {
    const messages = [
      organizationRequestMessage(requestID, 1, { name: "n", enrollmentPublicKey: "e", recoveryPublicKey: "r", apiKeySecret: "s" }),
      consoleLinkMessage(organizationID, requestID, 1, { clerkOrganizationID: "org_a", memberUserID: "user_a" }),
      memberDecisionMessage(organizationID, requestID, 1, { memberUserID: "user_a", decision: "approve" }),
      keyDecisionMessage(organizationID, requestID, 1, { keyID: "k", decision: "approve", name: "n", assistantIDs: null }),
      enrollmentRotationMessage(organizationID, requestID, 1, { signer: "enrollment", enrollmentPublicKey: "e", revokeAllKeys: false }),
    ];
    expect(new Set(messages.map(hex)).size).toBe(messages.length);
  });

  it("bind the secret, the Member and the decision", () => {
    const request = (apiKeySecret: string) => organizationRequestMessage(requestID, 1, { name: "n", enrollmentPublicKey: "e", recoveryPublicKey: "r", apiKeySecret });
    expect(hex(request("s1"))).not.toBe(hex(request("s2")));
    const link = (memberUserID: string) => consoleLinkMessage(organizationID, requestID, 1, { clerkOrganizationID: "org_a", memberUserID });
    expect(hex(link("user_a"))).not.toBe(hex(link("user_b")));
    const decide = (decision: "approve" | "remove") => memberDecisionMessage(organizationID, requestID, 1, { memberUserID: "user_a", decision });
    expect(hex(decide("approve"))).not.toBe(hex(decide("remove")));
  });

  it("accept only Clerk IDs and 32-byte secrets", () => {
    const signed = { organizationID, requestID: key, timestamp: 1, signature: "A".repeat(86) };
    expect(consoleLinkRequestSchema.safeParse({ ...signed, clerkOrganizationID: "org_a1", memberUserID: "user_a1" }).success).toBe(true);
    expect(consoleLinkRequestSchema.safeParse({ ...signed, clerkOrganizationID: "acme", memberUserID: "user_a1" }).success).toBe(false);
    const request = { requestID: key, timestamp: 1, signature: "A".repeat(86), name: "Acme", enrollmentPublicKey: key, recoveryPublicKey: key };
    expect(organizationRequestSchema.safeParse({ ...request, apiKeySecret: key }).success).toBe(true);
    expect(organizationRequestSchema.safeParse({ ...request, apiKeySecret: "short" }).success).toBe(false);
    expect(organizationRequestSchema.safeParse({ ...request, apiKeySecret: key, name: "a\u0000b" }).success).toBe(false);
  });

  it("compose the API key and format the fingerprint in eight groups", () => {
    expect(apiKeyOf("k".repeat(22), "s".repeat(43))).toBe(`wek_${"k".repeat(22)}_${"s".repeat(43)}`);
    expect(fingerprintOf(new Uint8Array(32).fill(255))).toBe("ffff-ffff-ffff-ffff-ffff-ffff-ffff-ffff");
    expect(fingerprintOf(utf8("0123456789abcdef0123"))).toMatch(/^([0-9a-f]{4}-){7}[0-9a-f]{4}$/);
  });
});
