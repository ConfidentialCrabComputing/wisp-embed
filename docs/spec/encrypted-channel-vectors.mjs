// Test vectors for docs/spec/encrypted-channel.md.
//
//   node docs/spec/encrypted-channel-vectors.mjs          check the JSON file against this script
//   node docs/spec/encrypted-channel-vectors.mjs --write  regenerate the JSON file
//
// Everything is computed with WebCrypto (crypto.subtle), the same API a browser has,
// and cross-checked against node:crypto. No dependencies.
import assert from "node:assert/strict";
import nodeCrypto from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const { subtle } = globalThis.crypto;
const OUT = new URL("./encrypted-channel-vectors.json", import.meta.url);

// ---- bytes -----------------------------------------------------------------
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

// ---- the protocol (spec section numbers in comments) -------------------------
const LABEL_KEY = utf8("wisp-embed/channel/v1/key");
const LABEL_KDF = utf8("wisp-embed/channel/v1/kdf");
const WINDOW = 1024;

const sha256 = async (b) => new Uint8Array(await subtle.digest("SHA-256", b));

// §3.3 report data
const keyHash = (enclaveKey) => sha256(cat(LABEL_KEY, enclaveKey));

// §4 key schedule
async function deriveKeys({ privateJwk, peerKey, nonce, channelId, clientKey, enclaveKey }) {
  const priv = await subtle.importKey("jwk", privateJwk, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const pub = await subtle.importKey("raw", peerKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256));
  const ikm = await subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const info = cat(LABEL_KDF, channelId, clientKey, enclaveKey);
  const okm = new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: nonce, info }, ikm, 512));
  return { shared, info, okm, kC2E: okm.slice(0, 32), kE2C: okm.slice(32, 64) };
}

// §5.1 padding
const requestPaddedLen = (payloadLen) => Math.max(256, 2 ** Math.ceil(Math.log2(4 + payloadLen)));
const eventPaddedLen = (payloadLen) => Math.ceil((4 + payloadLen) / 64) * 64;
function pad(payload, paddedLen) {
  const padLen = paddedLen - 4 - payload.length;
  return cat(u32(padLen), payload, new Uint8Array(padLen));
}
function unpad(plaintext) {
  if (plaintext.length < 4) throw new Error("bad_frame");
  const padLen = new DataView(plaintext.buffer, plaintext.byteOffset).getUint32(0);
  if (padLen > plaintext.length - 4) throw new Error("bad_frame");
  return plaintext.slice(4, plaintext.length - padLen);
}

// §5.2 nonce and AES-GCM
const gcmNonce = (counter, seq) => cat(u32(0), u32(counter), u32(seq));
async function seal(key, counter, seq, plaintext) {
  const k = await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  return new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: gcmNonce(counter, seq), tagLength: 128 }, k, plaintext));
}
async function open(key, counter, seq, sealed) {
  const k = await subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  try {
    return new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: gcmNonce(counter, seq), tagLength: 128 }, k, sealed));
  } catch {
    throw new Error("bad_frame");
  }
}

// §6 request, §7 response
const withHead = (head, body) => cat(u32(head.length), head, body);
const requestFrame = async (key, counter, head, body) => {
  const payload = withHead(head, body);
  const plaintext = pad(payload, requestPaddedLen(payload.length));
  return { payload, plaintext, frame: cat(u32(counter), await seal(key, counter, 0, plaintext)) };
};
const responseFrame = async (key, counter, seq, flags, content) => {
  const payload = cat(Uint8Array.of(flags), content);
  const plaintext = pad(payload, eventPaddedLen(payload.length));
  const frame = await seal(key, counter, seq, plaintext);
  return { payload, plaintext, frame, sse: `data: ${b64u(frame)}\n\n` };
};

// §8 replay window: the enclave's decision for one authenticated counter.
function makeWindow() {
  let highest = -1;
  const seen = new Set(); // ponytail: a Set, not a 1024-bit bitmap; same decisions, implementations use the bitmap
  return (c) => {
    if (c > highest) {
      highest = c;
      seen.add(c);
      for (const s of seen) if (s < highest - WINDOW) seen.delete(s);
      return "accept";
    }
    if (c < highest - WINDOW) return "counter_too_old";
    if (seen.has(c)) return "counter_replayed";
    seen.add(c);
    return "accept";
  };
}

// ---- fixed inputs ------------------------------------------------------------
const clientD = range(0x01, 32);
const enclaveD = range(0x21, 32);
const nonce = range(0xa0, 32);
const channelId = range(0xc0, 16);

// Public key from a fixed scalar. WebCrypto cannot do this, and never needs to:
// real keys come from generateKey. Vectors only.
function keyPair(d) {
  const ecdh = nodeCrypto.createECDH("prime256v1");
  ecdh.setPrivateKey(d);
  const pub = new Uint8Array(ecdh.getPublicKey());
  const jwk = { kty: "EC", crv: "P-256", d: b64u(d), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)) };
  return { pub, jwk, ecdh };
}

async function build() {
  const client = keyPair(clientD);
  const enclave = keyPair(enclaveD);
  const common = { nonce, channelId, clientKey: client.pub, enclaveKey: enclave.pub };

  // Handshake: both sides derive the same keys.
  const c = await deriveKeys({ ...common, privateJwk: client.jwk, peerKey: enclave.pub });
  const e = await deriveKeys({ ...common, privateJwk: enclave.jwk, peerKey: client.pub });
  assert.deepEqual(c.okm, e.okm);
  const kh = await keyHash(enclave.pub);
  const reportData = cat(kh, nonce);

  // Cross-check against node:crypto.
  assert.deepEqual(new Uint8Array(client.ecdh.computeSecret(enclave.pub)), c.shared);
  assert.deepEqual(new Uint8Array(nodeCrypto.hkdfSync("sha256", c.shared, nonce, c.info, 64)), c.okm);
  assert.deepEqual(new Uint8Array(nodeCrypto.createHash("sha256").update(LABEL_KEY).update(enclave.pub).digest()), kh);

  // Request, counter 7.
  const reqCounter = 7;
  const reqHead = utf8(
    JSON.stringify({
      method: "POST",
      path: "/v1/conversations/cnv_01/turns",
      headers: { authorization: "Bearer test-session-token", "content-type": "application/json" },
    }),
  );
  const reqBody = utf8(JSON.stringify({ message: { text: "What is my balance?" } }));
  const req = await requestFrame(c.kC2E, reqCounter, reqHead, reqBody);
  {
    const cipher = nodeCrypto.createCipheriv("aes-256-gcm", c.kC2E, gcmNonce(reqCounter, 0));
    const ct = Buffer.concat([cipher.update(req.plaintext), cipher.final(), cipher.getAuthTag()]);
    assert.deepEqual(new Uint8Array(ct), req.frame.slice(4));
  }
  assert.deepEqual(unpad(await open(e.kC2E, reqCounter, 0, req.frame.slice(4))), req.payload);

  // Response stream to that request: head, one coalesced batch of events, terminal.
  const resHead = utf8(JSON.stringify({ status: 200, headers: { "content-type": "text/event-stream" } }));
  const contents = [
    { flags: 0, content: withHead(resHead, new Uint8Array(0)) },
    {
      flags: 0,
      content: utf8(
        'event: delta\ndata: {"seq":1,"text":"Your balance"}\n\n' + 'event: delta\ndata: {"seq":2,"text":" is 42 EUR."}\n\n',
      ),
    },
    { flags: 1, content: utf8('event: end\ndata: {"seq":3,"reason":"completed"}\n\n') },
  ];
  const stream = [];
  for (const [seq, { flags, content }] of contents.entries()) {
    const f = await responseFrame(e.kE2C, reqCounter, seq, flags, content);
    assert.deepEqual(unpad(await open(c.kE2C, reqCounter, seq, f.frame)), f.payload);
    stream.push({ seq, flags, content, ...f });
  }
  // Strict order: frame 2 does not open as frame 1.
  await assert.rejects(open(c.kE2C, reqCounter, 1, stream[2].frame), /bad_frame/);

  // Rejections.
  const tampered = req.frame.slice();
  tampered[tampered.length - 1] ^= 0x01;
  await assert.rejects(open(e.kC2E, reqCounter, 0, tampered.slice(4)), /bad_frame/);

  // Padding boundaries: lengths only, through the functions the frames above use.
  const paddingCases = (paddedLen, expected) =>
    expected.map(([payloadLength, want]) => {
      const payload = new Uint8Array(payloadLength);
      const plaintext = pad(payload, paddedLen(payloadLength));
      assert.equal(plaintext.length, want, `padded length for a payload of ${payloadLength}`);
      assert.deepEqual(unpad(plaintext), payload);
      return { payload_length: payloadLength, padded_plaintext_length: plaintext.length };
    });
  const requestPadding = paddingCases(requestPaddedLen, [[0, 256], [252, 256], [253, 512], [508, 512], [509, 1024]]);
  const eventPadding = paddingCases(eventPaddedLen, [[1, 64], [60, 64], [61, 128], [124, 128], [125, 192]]);

  // pad_len one more than the plaintext can hold; the largest that fits still opens.
  const oversizedPad = cat(u32(61), new Uint8Array(60));
  assert.throws(() => unpad(oversizedPad), /bad_frame/);
  assert.equal(unpad(cat(u32(60), new Uint8Array(60))).length, 0);

  // pad_len read as a signed number, or 4 + pad_len computed in 32 bits, would let these through.
  const hugePads = [0x80000000, 0xffffffff].map((padLen) => {
    const plaintext = cat(u32(padLen), new Uint8Array(60));
    assert.throws(() => unpad(plaintext), /bad_frame/);
    return { plaintext: hex(plaintext), pad_len: padLen, result: "bad_frame" };
  });

  // No room for pad_len at all: reading it out of bounds, or len(plaintext) - 4 unsigned, would not give bad_frame.
  const shortPlaintexts = [0, 3].map((length) => {
    const plaintext = new Uint8Array(length);
    assert.throws(() => unpad(plaintext), /bad_frame/);
    return { plaintext: hex(plaintext), plaintext_length: length, result: "bad_frame" };
  });

  // The empty one is reachable: sealed, it is a 20-byte request frame that opens.
  const emptyFrame = cat(u32(8), await seal(c.kC2E, 8, 0, new Uint8Array(0)));
  assert.equal(emptyFrame.length, 20);
  assert.equal((await open(e.kC2E, 8, 0, emptyFrame.slice(4))).length, 0);

  const decide = makeWindow();
  const window = [0, 1, 1, 5, 3, 3, 2000, 976, 975, 5, 2000, 2001].map((counter) => ({ counter, result: decide(counter) }));

  return {
    spec: "docs/spec/encrypted-channel.md",
    encoding: "hex unless a field name ends in _utf8, _b64u or _sse",
    handshake: {
      client_private_d: hex(clientD),
      client_key: hex(client.pub),
      enclave_private_d: hex(enclaveD),
      enclave_key: hex(enclave.pub),
      nonce: hex(nonce),
      channel_id: hex(channelId),
      channel_id_b64u: b64u(channelId),
      request_body_utf8: JSON.stringify({ v: 1, nonce: b64u(nonce), client_key: b64u(client.pub) }),
      key_hash: hex(kh),
      report_data: hex(reportData),
      ecdh_shared_secret: hex(c.shared),
      hkdf_salt: hex(nonce),
      hkdf_info: hex(c.info),
      hkdf_okm: hex(c.okm),
      k_c2e: hex(c.kC2E),
      k_e2c: hex(c.kE2C),
    },
    request: {
      counter: reqCounter,
      head_utf8: Buffer.from(reqHead).toString(),
      body_utf8: Buffer.from(reqBody).toString(),
      payload: hex(req.payload),
      padded_plaintext_length: req.plaintext.length,
      padded_plaintext: hex(req.plaintext),
      gcm_nonce: hex(gcmNonce(reqCounter, 0)),
      http_body: hex(req.frame),
    },
    response: {
      request_counter: reqCounter,
      frames: stream.map((f) => ({
        seq: f.seq,
        flags: f.flags,
        content_utf8: f.seq === 0 ? undefined : Buffer.from(f.content).toString(),
        head_utf8: f.seq === 0 ? Buffer.from(resHead).toString() : undefined,
        payload: hex(f.payload),
        padded_plaintext_length: f.plaintext.length,
        padded_plaintext: hex(f.plaintext),
        gcm_nonce: hex(gcmNonce(reqCounter, f.seq)),
        frame: hex(f.frame),
        sse: f.sse,
      })),
    },
    rejected: {
      replayed_frame: {
        note: "request.http_body sent a second time on the same channel",
        http_body: hex(req.frame),
        first: "accept",
        second: "counter_replayed",
      },
      tampered_frame: {
        note: "request.http_body with the last bit flipped, sent on a fresh channel state",
        http_body: hex(tampered),
        result: "bad_frame",
      },
      reordered_stream_frame: {
        note: "response.frames[2].frame opened where seq 1 is expected",
        result: "bad_frame",
      },
      window: {
        note: "authenticated counters in arrival order on one fresh channel, with the enclave's decision for each",
        size: WINDOW,
        sequence: window,
      },
    },
    padding: {
      note: "lengths in bytes; padded_plaintext_length is len(u32(pad_len) ‖ payload ‖ padding), before sealing",
      request: requestPadding,
      stream_event: eventPadding,
      rejected_plaintext_huge_pad_len: {
        note: "64 bytes of opened plaintext each, with pad_len 0x80000000 and 0xFFFFFFFF: both negative when read as a signed 32-bit number, and 4 + 0xFFFFFFFF wraps to 3 in 32 bits",
        plaintexts: hugePads,
      },
      rejected_plaintext: {
        note: "64 bytes of opened plaintext whose pad_len is 61, one more than len(plaintext) - 4",
        plaintext: hex(oversizedPad),
        pad_len: 61,
        result: "bad_frame",
      },
      rejected_plaintext_too_short: {
        note: "opened plaintexts of 0 and 3 bytes, too short to hold pad_len; a request frame sealed over the empty one is exactly 20 bytes and passes the length check",
        plaintexts: shortPlaintexts,
      },
    },
  };
}

const json = JSON.stringify(await build(), null, 2) + "\n";
if (process.argv.includes("--write")) {
  writeFileSync(OUT, json);
  console.log("wrote", OUT.pathname);
} else {
  assert.equal(readFileSync(OUT, "utf8"), json, "vectors file is out of date: rerun with --write");
  console.log("vectors match");
}
