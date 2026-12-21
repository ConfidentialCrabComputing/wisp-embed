import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { subtle } = globalThis.crypto;
const vectorsFile = new URL("./browser-key-vectors.json", import.meta.url);

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (b) => Buffer.from(b).toString("hex");
const b64u = (b) => Buffer.from(b).toString("base64url");
const u32 = (n) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
};
const cat = (...parts) => new Uint8Array(Buffer.concat(parts));
const range = (from, len) => Uint8Array.from({ length: len }, (_, i) => from + i);
const lengthPrefixed = (...fields) => cat(...fields.flatMap((field) => [u32(field.length), field]));

const proofLabel = utf8("wisp-embed/browser-key/v1/proof");
const endUserLabel = utf8("wisp-embed/browser-key/v1/end-user");
const signing = { name: "ECDSA", hash: "SHA-256" };
const curve = { name: "ECDSA", namedCurve: "P-256" };

const proofMessage = (purpose, channelID, assistantID) => lengthPrefixed(proofLabel, utf8(purpose), channelID, utf8(assistantID.toLowerCase()));
const deriveEndUserID = async (organizationID, assistantID, publicKey) =>
  "bk_" + b64u(new Uint8Array(await subtle.digest("SHA-256", lengthPrefixed(endUserLabel, utf8(organizationID.toLowerCase()), utf8(assistantID.toLowerCase()), publicKey))));

function keyFromScalar(scalar) {
  const ecdh = nodeCrypto.createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(scalar));
  const pub = new Uint8Array(ecdh.getPublicKey());
  const jwk = { kty: "EC", crv: "P-256", d: b64u(scalar), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) };
  return { pub, jwk };
}

async function verifies(pub, signature, message) {
  const key = await subtle.importKey("raw", pub, curve, false, ["verify"]);
  const webcrypto = await subtle.verify(signing, key, signature, message);
  const node = nodeCrypto.verify("sha256", message, { key: nodeCrypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) }, format: "jwk" }), dsaEncoding: "ieee-p1363" }, signature);
  return webcrypto && node;
}

async function signature(jwk, pub, message, kept) {
  if (kept !== undefined && (await verifies(pub, Buffer.from(kept, "hex"), message))) {
    return kept;
  }
  const key = await subtle.importKey("jwk", jwk, curve, false, ["sign"]);
  const signed = new Uint8Array(await subtle.sign(signing, key, message));
  assert.ok(await verifies(pub, signed, message));
  return hex(signed);
}

function derInteger(bytes) {
  let start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start += 1;
  let value = bytes.subarray(start);
  if (value[0] & 0x80) value = cat(Uint8Array.of(0), value);
  return cat(Uint8Array.of(0x02, value.length), value);
}

function toDer(p1363) {
  const body = cat(derInteger(p1363.subarray(0, 32)), derInteger(p1363.subarray(32, 64)));
  return cat(Uint8Array.of(0x30, body.length), body);
}

async function holderVectors(organizationID, assistantID, pub) {
  const rootKey = range(0x10, 32);
  const endUserHash = range(0x80, 32);
  const publicKey = b64u(pub);
  const hkdfKey = await subtle.importKey("raw", rootKey, "HKDF", false, ["deriveBits"]);
  const storageKey = new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: utf8("wisp-embed/storage-keys/v1"), info: lengthPrefixed(utf8("wisp-embed/browser-key-digest/v1")) }, hkdfKey, 256));
  const hmacKey = await subtle.importKey("raw", storageKey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digestInput = lengthPrefixed(utf8(organizationID), utf8(assistantID), endUserHash, utf8(publicKey));
  const browserKeyDigest = new Uint8Array(await subtle.sign("HMAC", hmacKey, digestInput));
  const holderHash = new Uint8Array(await subtle.digest("SHA-256", cat(utf8("wisp-embed/conversation-holder/v1"), endUserHash, browserKeyDigest)));
  const nodeStorageKey = Buffer.from(nodeCrypto.hkdfSync("sha256", rootKey, utf8("wisp-embed/storage-keys/v1"), lengthPrefixed(utf8("wisp-embed/browser-key-digest/v1")), 32));
  assert.equal(hex(nodeCrypto.createHmac("sha256", nodeStorageKey).update(digestInput).digest()), hex(browserKeyDigest));
  assert.equal(hex(nodeCrypto.createHash("sha256").update(cat(utf8("wisp-embed/conversation-holder/v1"), endUserHash, browserKeyDigest)).digest()), hex(holderHash));
  return { rootKey: hex(rootKey), endUserHash: hex(endUserHash), organizationID, assistantID, publicKey, browserKeyDigest: hex(browserKeyDigest), holderHash: hex(holderHash), holderHashWithoutKey: hex(endUserHash) };
}

async function build(previous) {
  const scalar = range(0x41, 32);
  const { pub, jwk } = keyFromScalar(scalar);
  const channelID = range(0xc0, 16);
  const otherChannelID = range(0xd0, 16);
  const assistantID = "6f1c2b9e-4a7d-4e3b-9c51-2d8e7f0a1b34";
  const otherAssistantID = "0b5e9d2c-8f4a-4c61-a7e3-5d1f2b9c8e70";
  const organizationID = "3a7e5c1d-9b2f-4e8a-b6d4-0c1e2f3a4b5c";
  const proofs = {};
  for (const purpose of ["sessionToken", "request"]) {
    const message = proofMessage(purpose, channelID, assistantID);
    const sig = await signature(jwk, pub, message, previous?.proofs?.[purpose]?.signature);
    proofs[purpose] = { message: hex(message), signature: sig, header: `${b64u(pub)}.${b64u(Buffer.from(sig, "hex"))}` };
  }
  const header = proofs.request.header;
  const [encodedKey, encodedSignature] = header.split(".");
  const sig = Buffer.from(proofs.request.signature, "hex");
  const compressed = cat(Uint8Array.of(0x02 + (pub[64] & 1)), pub.slice(1, 33));
  const derSignature = toDer(sig);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const lastIndex = alphabet.indexOf(encodedSignature.at(-1));
  const fullLength = [
    { note: "a 65-byte key that starts with 0x02", header: `${b64u(cat(Uint8Array.of(0x02), pub.slice(1)))}.${encodedSignature}` },
    { note: "a key off the curve", header: `${b64u(cat(pub.slice(0, 64), Uint8Array.of(pub[64] ^ 1)))}.${encodedSignature}` },
    { note: "the dot one place early", header: `${encodedKey.slice(0, 86)}.${encodedKey.slice(86)}${encodedSignature}` },
    { note: "a third part, at the length of a proof", header: `${encodedKey}.${encodedSignature.slice(0, 84)}.x` },
    { note: "a signature whose last character is not canonical", header: `${encodedKey}.${encodedSignature.slice(0, -1)}${alphabet[lastIndex | 1]}` },
  ];
  for (const vector of fullLength) {
    assert.equal(vector.header.length, 174, vector.note);
  }
  assert.ok(nodeCrypto.verify("sha256", Buffer.from(proofs.request.message, "hex"), { key: nodeCrypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" }), dsaEncoding: "der" }, derSignature));
  const endUserID = await deriveEndUserID(organizationID, assistantID, pub);
  assert.equal(endUserID, "bk_" + nodeCrypto.createHash("sha256").update(lengthPrefixed(endUserLabel, utf8(organizationID), utf8(assistantID), pub)).digest("base64url"));
  return {
    inputs: { privateScalar: hex(scalar), channelID: hex(channelID), assistantID: assistantID, organizationID: organizationID },
    publicKey: hex(pub),
    proofs,
    endUserID,
    holder: await holderVectors(organizationID, assistantID, pub),
    rejected: [
      { note: "a request proof checked as a sessionToken proof", purpose: "sessionToken", channelID: hex(channelID), assistantID: assistantID, header },
      { note: "the proof checked on another channel", purpose: "request", channelID: hex(otherChannelID), assistantID: assistantID, header },
      { note: "the proof checked for another Assistant", purpose: "request", channelID: hex(channelID), assistantID: otherAssistantID, header },
      { note: "the compressed public key", purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: `${b64u(compressed)}.${encodedSignature}` },
      { note: "the signature in DER", purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: `${encodedKey}.${b64u(derSignature)}` },
      { note: "a signature one byte short", purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: `${encodedKey}.${b64u(sig.subarray(0, 63))}` },
      { note: "a third part", purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: `${header}.x` },
      { note: "padded base64", purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: `${encodedKey}=.${encodedSignature}` },
      { note: "a channel id of 15 bytes", purpose: "request", channelID: hex(channelID.slice(0, 15)), assistantID: assistantID, header },
      ...fullLength.map((vector) => ({ note: vector.note, purpose: "request", channelID: hex(channelID), assistantID: assistantID, header: vector.header })),
    ],
  };
}

let previous;
if (existsSync(vectorsFile)) {
  previous = JSON.parse(readFileSync(vectorsFile, "utf8"));
}
const json = JSON.stringify(await build(previous), null, 2) + "\n";
if (process.argv.includes("--write")) {
  writeFileSync(vectorsFile, json);
  console.log("wrote", vectorsFile.pathname);
} else {
  assert.equal(readFileSync(vectorsFile, "utf8"), json, "vectors file is out of date: rerun with --write");
  console.log("vectors match");
}
