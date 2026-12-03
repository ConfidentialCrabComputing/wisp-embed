import { describe, expect, it } from "vitest";
import { concatBytes, u32, utf8 } from "../src/channelBytes.js";
import { enrollmentMessage, enrollmentPurpose } from "../src/enrollment.js";
import { enrollmentRotationMessage, keyDecisionMessage, pendingKeyReadMessage, reachFields, signedMessage } from "../src/keyApproval.js";

const organizationID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const requestID = new Uint8Array(32).fill(7);

function framed(...fields: Uint8Array[]): Uint8Array {
  return concatBytes(...fields.flatMap((field) => [u32(field.length), field]));
}

describe("the signed key approval messages", () => {
  it("keep the enrollment message bytes of version 1", () => {
    const expected = framed(utf8(enrollmentPurpose), utf8(organizationID), requestID, utf8("1700000000"), utf8("backend"));
    expect(enrollmentMessage(organizationID, requestID, 1_700_000_000, "backend")).toEqual(expected);
    expect(signedMessage(enrollmentPurpose, organizationID, requestID, 1_700_000_000, [utf8("backend")])).toEqual(expected);
  });

  it("give each action its own purpose, so a signature for one never verifies another", () => {
    const read = pendingKeyReadMessage(organizationID, requestID, 1, "k".repeat(22));
    const decision = keyDecisionMessage(organizationID, requestID, 1, { keyID: "k".repeat(22), decision: "approve", name: "n", assistantIDs: null });
    const rotation = enrollmentRotationMessage(organizationID, requestID, 1, { signer: "enrollment", enrollmentPublicKey: "p", revokeAllKeys: false });
    expect(new Set([read, decision, rotation].map((message) => Buffer.from(message).toString("hex"))).size).toBe(3);
  });

  it("bind the reach in a stable order and tell all from some", () => {
    expect(reachFields(["b", "a"])).toEqual(reachFields(["a", "b"]));
    expect(reachFields(null)).toEqual([utf8("all")]);
    const approve = (assistantIDs: string[] | null) => keyDecisionMessage(organizationID, requestID, 1, { keyID: "k", decision: "approve", name: "n", assistantIDs });
    expect(approve(["a"])).not.toEqual(approve(null));
    expect(approve(["a"])).not.toEqual(approve(["a", "b"]));
  });

  it("bind the decision, the name and the revocation", () => {
    const decide = (decision: "approve" | "reject", name: string) => keyDecisionMessage(organizationID, requestID, 1, { keyID: "k", decision, name, assistantIDs: null });
    expect(decide("approve", "n")).not.toEqual(decide("reject", "n"));
    expect(decide("approve", "n")).not.toEqual(decide("approve", "m"));
    const rotate = (revokeAllKeys: boolean, recoveryPublicKey?: string) => enrollmentRotationMessage(organizationID, requestID, 1, { signer: "recovery", enrollmentPublicKey: "p", recoveryPublicKey, revokeAllKeys });
    expect(rotate(true)).not.toEqual(rotate(false));
    expect(rotate(false, "r")).not.toEqual(rotate(false));
  });
});
