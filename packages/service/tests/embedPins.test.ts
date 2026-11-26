import { generateKeyPairSync } from "node:crypto";
import { verifySignedExpectedDocument } from "@confidentialcrabcomputing/attestation-schema";
import { expect, test } from "vitest";
import { signPinSet, type PinSet } from "../scripts/embedPins.js";

const pinSet: PinSet = { label: "current", active: true, appId: "11".repeat(20), composeHash: "22".repeat(32), imageDigest: "33".repeat(32), mrtd: "44".repeat(48), keyProvider: "55".repeat(8) };

test("the signed Embed pins verify with the public key, carry one active set and the Unix time as version", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const now = new Date("2026-11-26T12:00:00Z");
  const envelope = signPinSet(pinSet, privateKey.export({ type: "pkcs8", format: "pem" }).toString(), now);
  const document = verifySignedExpectedDocument(envelope, publicKey.export({ type: "spki", format: "pem" }).toString());
  expect(document.version).toBe(now.getTime() / 1000);
  expect(document.pinSets.filter((set) => set.active)).toHaveLength(1);
  const other = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
  expect(() => verifySignedExpectedDocument(envelope, other)).toThrow();
});
