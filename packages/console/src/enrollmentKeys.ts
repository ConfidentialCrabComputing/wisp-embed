import {
  fromB64u,
  fromBase64,
  randomBytes,
  toB64u,
  toBase64,
} from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import {
  apiKeySecretBytes,
  fingerprintOf,
} from "@usewisp/embed-protocol/onboarding";

export interface EnrollmentSigner {
  kind: "key";
  publicKey: string;
  privateKey: CryptoKey;
  sign: (message: Bytes) => Promise<Bytes>;
}

export interface GeneratedKey extends EnrollmentSigner {
  pem: string;
}

const algorithm = { name: "Ed25519" };
const pemPattern =
  /^\s*-----BEGIN PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END PRIVATE KEY-----\s*$/;

async function signerOf(
  der: BufferSource,
  publicKey: string,
): Promise<EnrollmentSigner> {
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    der,
    algorithm,
    false,
    ["sign"],
  );
  return {
    kind: "key",
    publicKey,
    privateKey,
    sign: async (message) =>
      new Uint8Array(await crypto.subtle.sign(algorithm, privateKey, message)),
  };
}

function pemOf(der: ArrayBuffer): string {
  const body = toBase64(new Uint8Array(der)).replace(/.{64}(?=.)/g, "$&\n");
  return `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`;
}

export async function generateEnrollmentKey(): Promise<GeneratedKey> {
  const pair = (await crypto.subtle.generateKey(algorithm, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey("raw", pair.publicKey);
  const der = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  return {
    ...(await signerOf(der, toB64u(new Uint8Array(raw)))),
    pem: pemOf(der),
  };
}

/*
 * Reads a PKCS#8 PEM private key, as the CLI writes it or as
 * generateEnrollmentKey makes it, and gives a signer and the raw public key.
 * WebCrypto has no call that derives the public key, so a temporary
 * extractable import gives x through its JWK; the signer keeps only a
 * non-extractable import of the same bytes. Any file that is not an Ed25519
 * private key gives undefined.
 */
export async function readEnrollmentKey(
  text: string,
): Promise<EnrollmentSigner | undefined> {
  const body = pemPattern.exec(text)?.[1] ?? "";
  const der = fromBase64(body.replace(/\s/g, ""));
  if (!der) {
    return undefined;
  }
  try {
    const extractable = await crypto.subtle.importKey(
      "pkcs8",
      der,
      algorithm,
      true,
      ["sign"],
    );
    const { x } = await crypto.subtle.exportKey("jwk", extractable);
    if (!x) {
      return undefined;
    }
    return await signerOf(der, x);
  } catch {
    return undefined;
  }
}

export async function fingerprintOfPublicKey(
  publicKey: string,
): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    fromB64u(publicKey) ?? new Uint8Array(0),
  );
  return fingerprintOf(new Uint8Array(digest));
}

export function generateAPIKeySecret(): string {
  return toB64u(randomBytes(apiKeySecretBytes));
}
