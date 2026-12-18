import { describe, expect, it, vi } from "vitest";
import vectors from "../../../docs/spec/browser-key-vectors.json" with { type: "json" };
import { browserEndUserID, browserSessionTokenPath, generateBrowserKey, proofMessage, publicKeyOf, signProof, verifyProof } from "../src/browserKey.js";
import type { ProofPurpose } from "../src/browserKey.js";
import { toB64u } from "../src/channelBytes.js";
import { fromHex, toHex } from "./fixtures/hex.js";

const hex = fromHex;
const channelID = hex(vectors.inputs.channelID);
const assistantID = vectors.inputs.assistantID;
const purposes: ProofPurpose[] = ["sessionToken", "request"];

describe("the Browser Key proof", () => {
  it("signs the vector messages, and the vector signatures verify for their purpose, channel and Assistant", async () => {
    for (const purpose of purposes) {
      const vector = vectors.proofs[purpose];
      expect(toHex(proofMessage(purpose, channelID, assistantID))).toBe(vector.message);
      expect(toHex(proofMessage(purpose, channelID, assistantID.toUpperCase()))).toBe(vector.message);
      expect(await verifyProof(vector.header, purpose, channelID, assistantID)).toEqual(hex(vectors.publicKey));
    }
  });

  it("refuses every rejected vector, and a missing header", async () => {
    for (const rejected of vectors.rejected) {
      expect(await verifyProof(rejected.header, rejected.purpose as ProofPurpose, hex(rejected.channelID), rejected.assistantID), rejected.note).toBeUndefined();
    }
    expect(await verifyProof(undefined, "request", channelID, assistantID)).toBeUndefined();
  });

  it("refuses a header of any other length than a proof's before splitting it", async () => {
    const split = vi.spyOn(String.prototype, "split");
    expect(await verifyProof(".".repeat(4_000_000), "request", channelID, assistantID)).toBeUndefined();
    expect(await verifyProof(`${vectors.proofs.request.header}A`, "request", channelID, assistantID)).toBeUndefined();
    expect(split).not.toHaveBeenCalled();
    split.mockRestore();
  });

  it("derives the vector End User ID from the Organization, the Assistant and the key", async () => {
    expect(await browserEndUserID(vectors.inputs.organizationID, assistantID, hex(vectors.publicKey))).toBe(vectors.endUserID);
    expect(await browserEndUserID(vectors.inputs.organizationID.toUpperCase(), assistantID.toUpperCase(), hex(vectors.publicKey))).toBe(vectors.endUserID);
    expect(await browserEndUserID(vectors.inputs.organizationID, "0b5e9d2c-8f4a-4c61-a7e3-5d1f2b9c8e70", hex(vectors.publicKey))).not.toBe(vectors.endUserID);
  });

  it("makes a key whose private half cannot be exported, and whose proofs verify", async () => {
    const pair = await generateBrowserKey();
    await expect(crypto.subtle.exportKey("pkcs8", pair.privateKey)).rejects.toThrow();
    expect(pair.privateKey.extractable).toBe(false);
    const header = await signProof(pair, "request", channelID, assistantID);
    expect(header.split(".")[0]).toBe(toB64u(await publicKeyOf(pair)));
    expect(await verifyProof(header, "request", channelID, assistantID)).toEqual(await publicKeyOf(pair));
    expect(await verifyProof(header, "sessionToken", channelID, assistantID)).toBeUndefined();
  });

  it("names the route that mints a Browser Key's Session Token", () => {
    expect(browserSessionTokenPath(assistantID)).toBe(`/v1/assistants/${assistantID}/browser-session-tokens`);
  });
});
