import { describe, expect, it } from "vitest";
import vectors from "../../../docs/spec/encrypted-channel-vectors.json" with { type: "json" };
import { fromB64u, toB64u, utf8 } from "../src/channelBytes.js";
import { maxDataLineCharacters, maxEventPlaintext } from "../src/channelConstants.js";
import type { Bytes } from "../src/channelBytes.js";
import { deriveKeyMaterial, importPeerKey, keyHash } from "../src/channelKeys.js";
import { encodeRequestPayload, encodeResponsePayload, openRequest, openResponseFrame, sealRequest, sealResponseFrame } from "../src/channelFrames.js";
import { eventPaddedLength, gcmNonce, pad, requestPaddedLength, unpad } from "../src/channelSeal.js";
import { reportData } from "../src/tdxReportData.js";
import { fromHex, toHex } from "./fixtures/hex.js";

const { handshake, request, response, rejected, padding } = vectors;

async function privateKey(scalar: string, publicKey: string): Promise<CryptoKey> {
  const point = fromHex(publicKey);
  const jwk = { kty: "EC", crv: "P-256", d: toB64u(fromHex(scalar)), x: toB64u(point.slice(1, 33)), y: toB64u(point.slice(33)) };
  return crypto.subtle.importKey("jwk", jwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
}

function aesKey(hex: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", fromHex(hex), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

const context = { nonce: fromHex(handshake.nonce), channelID: fromHex(handshake.channel_id), clientKey: fromHex(handshake.client_key), enclaveKey: fromHex(handshake.enclave_key) };

async function material(scalar: string, ownKey: string, peerKey: string) {
  const peer = await importPeerKey(fromHex(peerKey));
  if (!peer) {
    throw new Error("the vector's peer key does not import");
  }
  return deriveKeyMaterial(await privateKey(scalar, ownKey), peer, context);
}

describe("the channel's handshake vectors", () => {
  it("derive the same shared secret, HKDF info and output, and both keys, on either side", async () => {
    const client = await material(handshake.client_private_d, handshake.client_key, handshake.enclave_key);
    const enclave = await material(handshake.enclave_private_d, handshake.enclave_key, handshake.client_key);
    for (const side of [client, enclave]) {
      expect([toHex(side.shared), toHex(side.info), toHex(side.okm)]).toEqual([handshake.ecdh_shared_secret, handshake.hkdf_info, handshake.hkdf_okm]);
      expect([toHex(side.okm.slice(0, 32)), toHex(side.okm.slice(32))]).toEqual([handshake.k_c2e, handshake.k_e2c]);
    }
    expect([toHex(context.nonce), toB64u(context.channelID)]).toEqual([handshake.hkdf_salt, handshake.channel_id_b64u]);
  });

  it("bind the enclave key and the nonce in the report data, and encode the request body", async () => {
    const hash = await keyHash(context.enclaveKey);
    expect([toHex(hash), toHex(reportData(hash, context.nonce))]).toEqual([handshake.key_hash, handshake.report_data]);
    expect(JSON.stringify({ v: 1, nonce: toB64u(context.nonce), client_key: toB64u(context.clientKey) })).toBe(handshake.request_body_utf8);
  });

  it("refuse a peer key that is not a 65-byte uncompressed point on the curve", async () => {
    const valid = fromHex(handshake.enclave_key);
    const offCurve = valid.slice();
    offCurve[64] = (offCurve[64] ?? 0) ^ 1;
    const compressed = valid.slice();
    compressed[0] = 0x02;
    for (const key of [valid.slice(0, 64), offCurve, compressed, new Uint8Array(65)]) {
      expect(await importPeerKey(key)).toBeUndefined();
    }
  });
});

describe("the channel's request vectors", () => {
  it("encode, pad and seal the request to its exact HTTP body, which opens back to the head and body", async () => {
    const payload = encodeRequestPayload(JSON.parse(request.head_utf8) as { method: string; path: string; headers: Record<string, string> }, utf8(request.body_utf8));
    expect([toHex(payload), requestPaddedLength(payload.length), toHex(pad(payload, request.padded_plaintext_length)), toHex(gcmNonce(request.counter, 0))]).toEqual([request.payload, request.padded_plaintext_length, request.padded_plaintext, request.gcm_nonce]);
    const key = await aesKey(handshake.k_c2e);
    expect(toHex(await sealRequest(key, request.counter, payload))).toBe(request.http_body);
    const opened = await openRequest(key, fromHex(request.http_body));
    expect([opened?.counter, opened?.head, new TextDecoder().decode(opened?.body)]).toEqual([request.counter, JSON.parse(request.head_utf8), request.body_utf8]);
  });

  it("refuse a tampered frame and a frame shorter than counter and tag", async () => {
    const key = await aesKey(handshake.k_c2e);
    expect(await openRequest(key, fromHex(rejected.tampered_frame.http_body))).toBeUndefined();
    expect(await openRequest(key, fromHex(request.http_body).slice(0, 19))).toBeUndefined();
  });
});

describe("the channel's response vectors", () => {
  it("encode, pad and seal each stream frame to its exact SSE line, and open it back", async () => {
    const key = await aesKey(handshake.k_e2c);
    for (const frame of response.frames) {
      let head: { status: number; headers: Record<string, string> } | undefined;
      if (frame.head_utf8 !== undefined) {
        head = JSON.parse(frame.head_utf8) as { status: number; headers: Record<string, string> };
      }
      const content = frame.content_utf8 ?? "";
      const payload = encodeResponsePayload(frame.flags === 1, head, utf8(content));
      expect([toHex(payload), eventPaddedLength(payload.length), toHex(gcmNonce(response.request_counter, frame.seq))]).toEqual([frame.payload, frame.padded_plaintext_length, frame.gcm_nonce]);
      const line = await sealResponseFrame(key, response.request_counter, frame.seq, payload);
      expect(line).toBe(frame.sse);
      const opened = await openResponseFrame(key, response.request_counter, frame.seq, line.slice(6, -2));
      expect([opened?.fin, opened?.head, new TextDecoder().decode(opened?.body)]).toEqual([frame.flags === 1, head, content]);
    }
  });

  it("refuse a frame opened out of order, an unknown flag and a value over the data-line limit", async () => {
    const key = await aesKey(handshake.k_e2c);
    const third = response.frames[2]?.sse.slice(6, -2) ?? "";
    expect(await openResponseFrame(key, response.request_counter, 1, third)).toBeUndefined();
    const flagged = await sealResponseFrame(key, 9, 1, Uint8Array.of(0x02, 0x41));
    expect(await openResponseFrame(key, 9, 1, flagged.slice(6, -2))).toBeUndefined();
    const oversized = (await sealResponseFrame(key, 9, 1, new Uint8Array(maxEventPlaintext))).slice(6, -2);
    expect(oversized.length).toBeGreaterThan(maxDataLineCharacters);
    expect(await openResponseFrame(key, 9, 1, oversized)).toBeUndefined();
    expect(fromB64u(third)).toBeDefined();
  });
});

describe("the channel's padding vectors", () => {
  it("pad requests to powers of two from 256 and events to multiples of 64", () => {
    expect(padding.request.map((entry) => requestPaddedLength(entry.payload_length))).toEqual(padding.request.map((entry) => entry.padded_plaintext_length));
    expect(padding.stream_event.map((entry) => eventPaddedLength(entry.payload_length))).toEqual(padding.stream_event.map((entry) => entry.padded_plaintext_length));
  });

  it("refuse a pad length past the plaintext, huge ones included, and a plaintext shorter than 4 bytes", () => {
    const refused: Bytes[] = [
      ...padding.rejected_plaintext_huge_pad_len.plaintexts.map((entry) => fromHex(entry.plaintext)),
      fromHex(padding.rejected_plaintext.plaintext),
      ...padding.rejected_plaintext_too_short.plaintexts.map((entry) => fromHex(entry.plaintext)),
    ];
    expect(refused.map((plaintext) => unpad(plaintext))).toEqual(refused.map(() => undefined));
  });
});
