import { concatBytes } from "./channelBytes.js";
import type { Bytes } from "./channelBytes.js";
import { kdfLabel, keyLabel, publicKeyBytes } from "./channelConstants.js";

const curve = { name: "ECDH", namedCurve: "P-256" } as const;

export interface ChannelKeyPair {
  privateKey: CryptoKey;
  publicKey: Bytes;
}

export interface KeyContext {
  nonce: Bytes;
  channelID: Bytes;
  clientKey: Bytes;
  enclaveKey: Bytes;
}

export interface KeyMaterial {
  shared: Bytes;
  info: Bytes;
  okm: Bytes;
}

export interface ChannelKeys {
  clientToEnclave: CryptoKey;
  enclaveToClient: CryptoKey;
}

export async function generateChannelKeyPair(): Promise<ChannelKeyPair> {
  const pair = await crypto.subtle.generateKey(curve, false, ["deriveBits"]);
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

export async function importPeerKey(raw: Bytes): Promise<CryptoKey | undefined> {
  if (raw.length !== publicKeyBytes || raw[0] !== 0x04) {
    return undefined;
  }
  try {
    return await crypto.subtle.importKey("raw", raw, curve, false, []);
  } catch {
    return undefined;
  }
}

export async function keyHash(enclaveKey: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concatBytes(keyLabel, enclaveKey)));
}

export async function deriveKeyMaterial(privateKey: CryptoKey, peerKey: CryptoKey, context: KeyContext): Promise<KeyMaterial> {
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: peerKey }, privateKey, 256));
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const info = concatBytes(kdfLabel, context.channelID, context.clientKey, context.enclaveKey);
  const okm = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: context.nonce, info }, ikm, 512));
  return { shared, info, okm };
}

function aesKey(raw: Bytes, usage: KeyUsage): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [usage]);
}

/*
 * Derives the two directional keys of a channel, both non-extractable, then
 * overwrites the shared secret and the key material this function owns.
 * The client seals with clientToEnclave and opens with enclaveToClient; the
 * enclave the other way round.
 */
export async function deriveChannelKeys(privateKey: CryptoKey, peerKey: CryptoKey, context: KeyContext, side: "client" | "enclave"): Promise<ChannelKeys> {
  const material = await deriveKeyMaterial(privateKey, peerKey, context);
  material.shared.fill(0);
  let clientToEnclaveUsage: KeyUsage = "decrypt";
  let enclaveToClientUsage: KeyUsage = "encrypt";
  if (side === "client") {
    clientToEnclaveUsage = "encrypt";
    enclaveToClientUsage = "decrypt";
  }
  const keys = { clientToEnclave: await aesKey(material.okm.subarray(0, 32), clientToEnclaveUsage), enclaveToClient: await aesKey(material.okm.subarray(32, 64), enclaveToClientUsage) };
  material.okm.fill(0);
  return keys;
}
