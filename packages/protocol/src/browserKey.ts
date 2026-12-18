import { concatBytes, fromB64u, toB64u, u32, utf8 } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import { channelIDBytes, publicKeyBytes } from "./channelConstants.js";

export const browserKeyHeader = "x-wisp-browser-key";
const proofLabel = "wisp-embed/browser-key/v1/proof";
const endUserLabel = "wisp-embed/browser-key/v1/end-user";
const signatureBytes = 64;
const endUserPrefix = "bk_";

export type ProofPurpose = "sessionToken" | "request";

const proofHeaderLength = Math.ceil((publicKeyBytes * 4) / 3) + 1 + Math.ceil((signatureBytes * 4) / 3);

const curve = { name: "ECDSA", namedCurve: "P-256" } as const;
const algorithm = { name: "ECDSA", hash: "SHA-256" } as const;

function lengthPrefixed(...fields: Uint8Array[]): Bytes {
  return concatBytes(...fields.flatMap((field) => [u32(field.length), field]));
}

export function proofMessage(purpose: ProofPurpose, channelID: Uint8Array, assistantID: string): Bytes {
  return lengthPrefixed(utf8(proofLabel), utf8(purpose), channelID, utf8(assistantID.toLowerCase()));
}

export function browserSessionTokenPath(assistantID: string): string {
  return `/v1/assistants/${encodeURIComponent(assistantID)}/browser-session-tokens`;
}

export async function generateBrowserKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(curve, false, ["sign", "verify"]);
}

export async function publicKeyOf(pair: CryptoKeyPair): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
}

export async function signProof(pair: CryptoKeyPair, purpose: ProofPurpose, channelID: Uint8Array, assistantID: string): Promise<string> {
  const signature = new Uint8Array(await crypto.subtle.sign(algorithm, pair.privateKey, proofMessage(purpose, channelID, assistantID)));
  return `${toB64u(await publicKeyOf(pair))}.${toB64u(signature)}`;
}

async function importVerifier(raw: Bytes): Promise<CryptoKey | undefined> {
  if (raw.length !== publicKeyBytes || raw[0] !== 0x04) {
    return undefined;
  }
  try {
    return await crypto.subtle.importKey("raw", raw, curve, false, ["verify"]);
  } catch {
    return undefined;
  }
}

/*
 * Checks a Browser Key proof as the header carries it: the 65-byte
 * uncompressed public key and the 64-byte IEEE P1363 signature, each in
 * base64url, joined by a dot, 174 characters in all, checked before anything
 * is split or decoded. It answers the public key when the signature
 * covers this purpose, channel and Assistant, and undefined for anything
 * else.
 */
export async function verifyProof(header: string | undefined, purpose: ProofPurpose, channelID: Uint8Array, assistantID: string): Promise<Bytes | undefined> {
  if (header?.length !== proofHeaderLength) {
    return undefined;
  }
  const [encodedKey = "", encodedSignature = "", ...rest] = header.split(".", 3);
  const raw = fromB64u(encodedKey);
  const signature = fromB64u(encodedSignature);
  if (rest.length > 0 || channelID.length !== channelIDBytes || !raw || signature?.length !== signatureBytes) {
    return undefined;
  }
  const verifier = await importVerifier(raw);
  if (!verifier || !(await crypto.subtle.verify(algorithm, verifier, signature, proofMessage(purpose, channelID, assistantID)))) {
    return undefined;
  }
  return raw;
}

export async function browserEndUserID(organizationID: string, assistantID: string, publicKey: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", lengthPrefixed(utf8(endUserLabel), utf8(organizationID.toLowerCase()), utf8(assistantID.toLowerCase()), publicKey));
  return `${endUserPrefix}${toB64u(new Uint8Array(digest))}`;
}
