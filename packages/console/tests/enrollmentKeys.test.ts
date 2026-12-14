import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from "node:crypto";
import { fromB64u, randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import { fingerprintOf } from "@usewisp/embed-protocol/onboarding";
import { keyDecisionMessage } from "@usewisp/embed-protocol/keyApproval";
import { describe, expect, it } from "vitest";
import {
  fingerprintOfPublicKey,
  generateAPIKeySecret,
  generateEnrollmentKey,
  readEnrollmentKey,
} from "../src/enrollmentKeys.js";
import { verifies, wispOrganizationID as organizationID } from "./signedFakes.js";

function nodePublicKey(pem: string): string {
  return String(
    createPublicKey(createPrivateKey(pem)).export({ format: "jwk" }).x,
  );
}

describe("enrollment keys in the browser", () => {
  it("generates a PKCS#8 PEM that Node reads, with the same public key", async () => {
    const generated = await generateEnrollmentKey();
    expect(generated.pem).toMatch(
      /^-----BEGIN PRIVATE KEY-----\n([A-Za-z0-9+/=]{1,64}\n)+-----END PRIVATE KEY-----\n$/,
    );
    expect(nodePublicKey(generated.pem)).toBe(generated.publicKey);
    expect(fromB64u(generated.publicKey)?.length).toBe(32);
  });

  it("reads a key the CLI writes and signs a protocol message Node verifies", async () => {
    const pair = generateKeyPairSync("ed25519");
    const pem = pair.privateKey
      .export({ format: "pem", type: "pkcs8" })
      .toString();
    const signer = await readEnrollmentKey(pem);
    expect(signer?.publicKey).toBe(nodePublicKey(pem));
    const message = keyDecisionMessage(organizationID, randomBytes(32), 1, {
      keyID: "k".repeat(22),
      decision: "approve",
      name: "Backend",
      assistantIDs: null,
    });
    const signature = toB64u((await signer?.sign(message)) ?? new Uint8Array(0));
    expect(verifies(message, signer?.publicKey ?? "", signature)).toBe(true);
    const changed = keyDecisionMessage(organizationID, randomBytes(32), 1, {
      keyID: "k".repeat(22),
      decision: "reject",
      name: "Backend",
      assistantIDs: null,
    });
    expect(verifies(changed, signer?.publicKey ?? "", signature)).toBe(false);
  });

  it("reads back the PEM it generates", async () => {
    const generated = await generateEnrollmentKey();
    const signer = await readEnrollmentKey(generated.pem);
    expect(signer?.publicKey).toBe(generated.publicKey);
  });

  it("refuses a key that is not Ed25519, and text that is not a PEM key", async () => {
    const ecdsa = generateKeyPairSync("ec", { namedCurve: "P-256" })
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    const x25519 = generateKeyPairSync("x25519")
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    const publicPEM = generateKeyPairSync("ed25519")
      .publicKey.export({ format: "pem", type: "spki" })
      .toString();
    expect(await readEnrollmentKey(ecdsa)).toBeUndefined();
    expect(await readEnrollmentKey(x25519)).toBeUndefined();
    expect(await readEnrollmentKey(publicPEM)).toBeUndefined();
    expect(await readEnrollmentKey("hello")).toBeUndefined();
    for (const body of ["AAAA", "AAA"]) {
      expect(
        await readEnrollmentKey(
          `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
        ),
      ).toBeUndefined();
    }
  });

  it("computes the fingerprint Node and the protocol compute", async () => {
    const generated = await generateEnrollmentKey();
    const digest = createHash("sha256")
      .update(fromB64u(generated.publicKey) ?? new Uint8Array(0))
      .digest();
    expect(await fingerprintOfPublicKey(generated.publicKey)).toBe(
      fingerprintOf(Uint8Array.from(digest)),
    );
  });

  it("refuses a multi-line Ed448 key", async () => {
    const pem = generateKeyPairSync("ed448")
      .privateKey.export({ format: "pem", type: "pkcs8" })
      .toString();
    expect(pem.split("\n").length).toBeGreaterThan(3);
    expect(await readEnrollmentKey(pem)).toBeUndefined();
  });

  it("gives a fingerprint even for text that is not a public key", async () => {
    expect(await fingerprintOfPublicKey("!")).toMatch(/^([0-9a-f]{4}-){7}[0-9a-f]{4}$/);
  });

  it("keeps only a non-extractable private key in the signer", async () => {
    const generated = await generateEnrollmentKey();
    const read = await readEnrollmentKey(generated.pem);
    for (const signer of [generated, read]) {
      expect(signer?.privateKey.extractable).toBe(false);
      await expect(
        crypto.subtle.exportKey("pkcs8", signer?.privateKey as CryptoKey),
      ).rejects.toThrow();
    }
  });

  it("generates a 32-byte API key secret", () => {
    expect(fromB64u(generateAPIKeySecret())?.length).toBe(32);
    expect(generateAPIKeySecret()).not.toBe(generateAPIKeySecret());
  });
});
