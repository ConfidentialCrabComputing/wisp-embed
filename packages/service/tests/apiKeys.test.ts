import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKey, verifierOf, verifierPurpose } from "../src/apiKeys.js";
import { deriveKey } from "../src/rootKey.js";

const keyID = "A".repeat(22);
const secret = "s".repeat(43);
const organizationID = "6f1c9a52-6c5e-4f55-9a47-2c3b0f2a9d11";
const assistantA = "0b6f5f4e-1d1c-4a51-8e0f-3a9a3b1e2c01";
const assistantB = "0b6f5f4e-1d1c-4a51-8e0f-3a9a3b1e2c02";

describe("the API key format", () => {
  it("splits a well-formed key into its public id and its secret", () => {
    expect(parseKey(`wek_${keyID}_${secret}`)).toEqual({ keyID, secret });
    expect(parseKey(`wek_${"a-_b".repeat(5)}xy_${secret}`)).toEqual({ keyID: `${"a-_b".repeat(5)}xy`, secret });
  });

  it("refuses keys of the wrong shape before any lookup", () => {
    for (const presented of ["", `wek_${keyID}_${secret}x`, `xyz_${keyID}_${secret}`, `wek_${keyID}-${secret}`, `wek_${"!".repeat(22)}_${secret}`]) {
      expect(parseKey(presented), presented).toBeUndefined();
    }
  });
});

describe("the API key verifier", () => {
  const verifierKey = deriveKey(randomBytes(32), verifierPurpose);
  const binding = { keyID, organizationID, assistantIDs: [assistantA, assistantB] };
  const verifier = verifierOf(verifierKey, binding, secret);

  it("is a 32-byte HMAC that does not depend on the order of the scope", () => {
    expect(verifier).toHaveLength(32);
    expect(verifierOf(verifierKey, { ...binding, assistantIDs: [assistantB, assistantA] }, secret)).toEqual(verifier);
  });

  it("binds the key id, the Organization, the scope, the secret and the root key", () => {
    const others = [
      verifierOf(verifierKey, { ...binding, keyID: "B".repeat(22) }, secret),
      verifierOf(verifierKey, { ...binding, organizationID: assistantA }, secret),
      verifierOf(verifierKey, { ...binding, assistantIDs: [assistantA] }, secret),
      verifierOf(verifierKey, { ...binding, assistantIDs: null }, secret),
      verifierOf(verifierKey, binding, "t".repeat(43)),
      verifierOf(deriveKey(randomBytes(32), verifierPurpose), binding, secret),
    ];
    for (const other of others) {
      expect(other.equals(verifier)).toBe(false);
    }
  });
});
