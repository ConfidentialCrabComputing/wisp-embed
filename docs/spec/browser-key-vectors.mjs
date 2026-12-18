// Test vectors for docs/spec/browser-key.md.
//
//   node docs/spec/browser-key-vectors.mjs          check the JSON file against this script
//   node docs/spec/browser-key-vectors.mjs --write  regenerate the JSON file
//
// Everything is computed with WebCrypto (crypto.subtle), the same API a browser has,
// and cross-checked against node:crypto. ECDSA signatures are randomized, so the
// check keeps the signatures already in the file once both APIs verify them.
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const { subtle } = globalThis.crypto;
const OUT = new URL("./browser-key-vectors.json", import.meta.url);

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

const PROOF_LABEL = utf8("wisp-embed/browser-key/v1/proof");
const END_USER_LABEL = utf8("wisp-embed/browser-key/v1/end-user");
const SIGNING = { name: "ECDSA", hash: "SHA-256" };
const CURVE = { name: "ECDSA", namedCurve: "P-256" };

const proofMessage = (purpose, channelId, assistantId) => lengthPrefixed(PROOF_LABEL, utf8(purpose), channelId, utf8(assistantId.toLowerCase()));
const endUserId = async (organizationId, assistantId, publicKey) =>
  "bk_" + b64u(new Uint8Array(await subtle.digest("SHA-256", lengthPrefixed(END_USER_LABEL, utf8(organizationId.toLowerCase()), utf8(assistantId.toLowerCase()), publicKey))));

function keyFromScalar(scalar) {
  const ecdh = nodeCrypto.createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(scalar));
  const pub = new Uint8Array(ecdh.getPublicKey());
  const jwk = { kty: "EC", crv: "P-256", d: b64u(scalar), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) };
  return { pub, jwk };
}

async function verifies(pub, signature, message) {
  const key = await subtle.importKey("raw", pub, CURVE, false, ["verify"]);
  const webcrypto = await subtle.verify(SIGNING, key, signature, message);
  const node = nodeCrypto.verify("sha256", message, { key: nodeCrypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) }, format: "jwk" }), dsaEncoding: "ieee-p1363" }, signature);
  return webcrypto && node;
}

async function signature(jwk, pub, message, kept) {
  if (kept !== undefined && (await verifies(pub, Buffer.from(kept, "hex"), message))) {
    return kept;
  }
  const key = await subtle.importKey("jwk", jwk, CURVE, false, ["sign"]);
  const signed = new Uint8Array(await subtle.sign(SIGNING, key, message));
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

async function build(previous) {
  const scalar = range(0x41, 32);
  const { pub, jwk } = keyFromScalar(scalar);
  const channelId = range(0xc0, 16);
  const otherChannelId = range(0xd0, 16);
  const assistantId = "6f1c2b9e-4a7d-4e3b-9c51-2d8e7f0a1b34";
  const otherAssistantId = "0b5e9d2c-8f4a-4c61-a7e3-5d1f2b9c8e70";
  const organizationId = "3a7e5c1d-9b2f-4e8a-b6d4-0c1e2f3a4b5c";
  const proofs = {};
  for (const purpose of ["sessionToken", "request"]) {
    const message = proofMessage(purpose, channelId, assistantId);
    const sig = await signature(jwk, pub, message, previous?.proofs?.[purpose]?.signature);
    proofs[purpose] = { message: hex(message), signature: sig, header: `${b64u(pub)}.${b64u(Buffer.from(sig, "hex"))}` };
  }
  const header = proofs.request.header;
  const [encodedKey, encodedSignature] = header.split(".");
  const sig = Buffer.from(proofs.request.signature, "hex");
  const compressed = cat(Uint8Array.of(0x02 + (pub[64] & 1)), pub.slice(1, 33));
  const derSignature = toDer(sig);
  assert.ok(nodeCrypto.verify("sha256", Buffer.from(proofs.request.message, "hex"), { key: nodeCrypto.createPublicKey({ key: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, format: "jwk" }), dsaEncoding: "der" }, derSignature));
  const user = await endUserId(organizationId, assistantId, pub);
  assert.equal(user, "bk_" + nodeCrypto.createHash("sha256").update(lengthPrefixed(END_USER_LABEL, utf8(organizationId), utf8(assistantId), pub)).digest("base64url"));
  return {
    inputs: { private_scalar: hex(scalar), channel_id: hex(channelId), assistant_id: assistantId, organization_id: organizationId },
    public_key: hex(pub),
    proofs,
    end_user_id: user,
    rejected: [
      { note: "a request proof checked as a sessionToken proof", purpose: "sessionToken", channel_id: hex(channelId), assistant_id: assistantId, header },
      { note: "the proof checked on another channel", purpose: "request", channel_id: hex(otherChannelId), assistant_id: assistantId, header },
      { note: "the proof checked for another Assistant", purpose: "request", channel_id: hex(channelId), assistant_id: otherAssistantId, header },
      { note: "the compressed public key", purpose: "request", channel_id: hex(channelId), assistant_id: assistantId, header: `${b64u(compressed)}.${encodedSignature}` },
      { note: "the signature in DER", purpose: "request", channel_id: hex(channelId), assistant_id: assistantId, header: `${encodedKey}.${b64u(derSignature)}` },
      { note: "a signature one byte short", purpose: "request", channel_id: hex(channelId), assistant_id: assistantId, header: `${encodedKey}.${b64u(sig.subarray(0, 63))}` },
      { note: "a third part", purpose: "request", channel_id: hex(channelId), assistant_id: assistantId, header: `${header}.x` },
      { note: "padded base64", purpose: "request", channel_id: hex(channelId), assistant_id: assistantId, header: `${encodedKey}=.${encodedSignature}` },
      { note: "a channel id of 15 bytes", purpose: "request", channel_id: hex(channelId.slice(0, 15)), assistant_id: assistantId, header },
    ],
  };
}

const previous = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : undefined;
const json = JSON.stringify(await build(previous), null, 2) + "\n";
if (process.argv.includes("--write")) {
  writeFileSync(OUT, json);
  console.log("wrote", OUT.pathname);
} else {
  assert.equal(readFileSync(OUT, "utf8"), json, "vectors file is out of date: rerun with --write");
  console.log("vectors match");
}
