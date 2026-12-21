import { describe, expect, it } from "vitest";
import { verifierPurpose } from "../src/apiKeys.js";
import { createKeyring, deriveKey, dstackRootKey, holderHash, lengthPrefixed } from "../src/rootKey.js";
import { sessionTokenPurpose } from "../src/sessionTokens.js";
import { vectorEndUserHash, vectorEndUserID, vectorOrganizationID, vectorOrganizationKey, vectorRoot } from "./helpers/vectors.js";
import vectors from "../../../docs/spec/browser-key-vectors.json" with { type: "json" };

const otherOrganizationID = "0b9e3c7a-2f4d-4e1b-8a6c-5d7e9f0a1b2c";

describe("the root key derivations", () => {
  it("encodes fields as a 4-byte big-endian length followed by their bytes", () => {
    expect(lengthPrefixed(["ab", Buffer.from([1, 2]), ""]).toString("hex")).toBe("00000002616200000002010200000000");
  });

  it("keeps the API key verifier and Session Token keys byte for byte", () => {
    expect(deriveKey(vectorRoot, verifierPurpose).toString("hex")).toBe("60f0f7a12cc5c03e8f83e6aeeb4d2a85ca203539f828b5bc6451c6e23bc99151");
    expect(deriveKey(vectorRoot, sessionTokenPurpose).toString("hex")).toBe("295cbe96428bdef371ab4c4b51826d1dd0172dfb4f8b721399db13b706c3aac0");
  });

  it("derives the End User hash and both content keys from frozen labels", () => {
    const keyring = createKeyring(vectorRoot);
    const endUserHash = keyring.endUserHash(vectorOrganizationID, vectorEndUserID);
    expect(endUserHash.toString("hex")).toBe(vectorEndUserHash);
    expect(keyring.endUserKey(vectorOrganizationID, endUserHash).toString("hex")).toBe("dff399575c6075fa6fd191e6467d031806f837c19a08272614e594c967cf77af");
    expect(keyring.organizationKey(vectorOrganizationID).toString("hex")).toBe(vectorOrganizationKey);
  });

  it("gives the same End User id in two Organizations unlinkable hashes and separate keys", () => {
    const keyring = createKeyring(vectorRoot);
    const elsewhere = keyring.endUserHash(otherOrganizationID, vectorEndUserID);
    expect(elsewhere.toString("hex")).toBe("ea7cec9a2d38d35614395685d2942dfc6052d4cf0c0b3480cbd7f6ea4dc23680");
    expect(keyring.endUserKey(otherOrganizationID, elsewhere)).not.toEqual(keyring.endUserKey(vectorOrganizationID, keyring.endUserHash(vectorOrganizationID, vectorEndUserID)));
    expect(keyring.organizationKey(otherOrganizationID)).not.toEqual(keyring.organizationKey(vectorOrganizationID));
  });

  it("derives the usage group hash from its own frozen label, unlinkable to the End User hash and across Organizations", () => {
    const keyring = createKeyring(vectorRoot);
    const groupHash = keyring.usageGroupHash(vectorOrganizationID, vectorEndUserID);
    expect(groupHash.toString("hex")).toBe("a1fb812e9eaedfd99924034fd7598449b598aeedfc62dae59015d2733286e66d");
    expect(groupHash).not.toEqual(keyring.endUserHash(vectorOrganizationID, vectorEndUserID));
    expect(keyring.usageGroupHash(otherOrganizationID, vectorEndUserID)).not.toEqual(groupHash);
    expect(createKeyring(Buffer.alloc(32, 7)).usageGroupHash(vectorOrganizationID, vectorEndUserID)).not.toEqual(groupHash);
  });

  it("computes the digest and the holder of the spec vectors", () => {
    const { holder } = vectors;
    const digest = createKeyring(Buffer.from(holder.rootKey, "hex")).browserKeyDigest(holder.organizationID, holder.assistantID, Buffer.from(holder.endUserHash, "hex"), holder.publicKey);
    const endUserHash = Buffer.from(holder.endUserHash, "hex");
    expect([digest.toString("hex"), holderHash(endUserHash, digest).toString("hex"), holderHash(endUserHash, null).toString("hex")]).toEqual([holder.browserKeyDigest, holder.holderHash, holder.holderHashWithoutKey]);
  });

  it("derives the Browser Key digest from its own frozen label, and the holder of a Conversation from it", () => {
    const keyring = createKeyring(vectorRoot);
    const assistantID = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
    const endUserHash = Buffer.from(vectorEndUserHash, "hex");
    const digest = keyring.browserKeyDigest(vectorOrganizationID, assistantID, endUserHash, "BPublicKeyOfTheBrowser");
    expect(digest.toString("hex")).toBe("c5e8068b8438e8c1602ed57cc05e4ffe03ea081322c2f3ab37ad0f0849471d11");
    expect(holderHash(endUserHash, digest).toString("hex")).toBe("326924ee92d93898a6935d782a881fcdbd208024e5ef8489b135deefaf9fcca1");
    expect(holderHash(endUserHash, null)).toBe(endUserHash);
    expect(keyring.browserKeyDigest(vectorOrganizationID, assistantID, endUserHash, "AnotherKey")).not.toEqual(digest);
    expect(keyring.browserKeyDigest(otherOrganizationID, assistantID, endUserHash, "BPublicKeyOfTheBrowser")).not.toEqual(digest);
    expect(keyring.browserKeyDigest(vectorOrganizationID, assistantID, Buffer.alloc(32), "BPublicKeyOfTheBrowser")).not.toEqual(digest);
  });

  it("takes the dstack root from one frozen path and only at 32 bytes", async () => {
    const paths: (string | undefined)[] = [];
    const client = (key: Uint8Array) => ({
      getKey: async (path?: string) => {
        paths.push(path);
        return { __name__: "GetKeyResponse" as const, key, signature_chain: [] };
      },
    });
    expect(await dstackRootKey(client(new Uint8Array(32).fill(7)))).toEqual(Buffer.alloc(32, 7));
    expect(paths).toEqual(["wisp-embed/root-key/v1"]);
    await expect(dstackRootKey(client(new Uint8Array(31)))).rejects.toThrow("32-byte");
    await expect(dstackRootKey(client(new Uint8Array(64)))).rejects.toThrow("32-byte");
  });

  it("derives nothing in common from another root", () => {
    const keyring = createKeyring(vectorRoot);
    const other = createKeyring(Buffer.alloc(32, 7));
    const hash = keyring.endUserHash(vectorOrganizationID, vectorEndUserID);
    expect(other.endUserHash(vectorOrganizationID, vectorEndUserID)).not.toEqual(hash);
    expect(other.endUserKey(vectorOrganizationID, hash)).not.toEqual(keyring.endUserKey(vectorOrganizationID, hash));
    expect(other.organizationKey(vectorOrganizationID)).not.toEqual(keyring.organizationKey(vectorOrganizationID));
  });
});
