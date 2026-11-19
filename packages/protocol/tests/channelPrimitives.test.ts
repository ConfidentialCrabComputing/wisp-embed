import { describe, expect, it } from "vitest";
import { concatBytes, equalBytes, fromB64u, fromBase64, fromUTF8, randomBytes, readU32, toB64u, toBase64, u32, utf8 } from "../src/channelBytes.js";
import { channelErrorStatuses, maxDataLineCharacters, maxTunnelBody, minFrameBytes } from "../src/channelConstants.js";
import { encodeRequestPayload, encodeResponsePayload, frameCounter, openRequest, openResponseFrame, responsePayloadOverhead, sealRequest, sealResponseFrame } from "../src/channelFrames.js";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey, keyHash } from "../src/channelKeys.js";
import { retryAfterSeconds, retryAtFrom } from "../src/channelRetryAfter.js";
import { quoteReportData, reportData } from "../src/tdxReportData.js";

async function channelBetweenTwoSides() {
  const client = await generateChannelKeyPair();
  const enclave = await generateChannelKeyPair();
  const context = { nonce: randomBytes(32), channelID: randomBytes(16), clientKey: client.publicKey, enclaveKey: enclave.publicKey };
  const enclavePeer = await importPeerKey(enclave.publicKey);
  const clientPeer = await importPeerKey(client.publicKey);
  if (!enclavePeer || !clientPeer) {
    throw new Error("generated keys do not import");
  }
  return { client: await deriveChannelKeys(client.privateKey, enclavePeer, context, "client"), enclave: await deriveChannelKeys(enclave.privateKey, clientPeer, context, "enclave"), client65: client.publicKey };
}

describe("channel keys", () => {
  it("are generated fresh, agree on both sides, seal only in their direction and cannot be exported", async () => {
    const { client, enclave, client65 } = await channelBetweenTwoSides();
    expect([client65.length, client65[0]]).toEqual([65, 4]);
    const frame = await sealRequest(client.clientToEnclave, 3, encodeRequestPayload({ method: "GET", path: "/v1/x?y=1", headers: { a: "b" } }, utf8("")));
    expect((await openRequest(enclave.clientToEnclave, frame))?.head).toEqual({ method: "GET", path: "/v1/x?y=1", headers: { a: "b" } });
    const line = await sealResponseFrame(enclave.enclaveToClient, 3, 0, encodeResponsePayload(true, { status: 204, headers: {} }, utf8("")));
    expect(await openResponseFrame(client.enclaveToClient, 3, 0, line.slice(6, -2))).toMatchObject({ fin: true, head: { status: 204, headers: {} } });
    await expect(crypto.subtle.exportKey("raw", client.clientToEnclave)).rejects.toThrow();
    await expect(crypto.subtle.encrypt({ name: "AES-GCM", iv: new Uint8Array(12) }, client.enclaveToClient, new Uint8Array(1))).rejects.toThrow();
    const other = await generateChannelKeyPair();
    expect(equalBytes(other.publicKey, client65)).toBe(false);
  });

  it("hash the enclave key under the key label into the first half of the report data", async () => {
    const enclave = await generateChannelKeyPair();
    const nonce = randomBytes(32);
    const data = reportData(await keyHash(enclave.publicKey), nonce);
    expect([data.length, equalBytes(data.slice(32), nonce)]).toEqual([64, true]);
  });
});

describe("frames", () => {
  it("refuse a request payload whose head is longer than the payload, not UTF-8 or not JSON", async () => {
    const { client, enclave } = await channelBetweenTwoSides();
    const layouts = [concatBytes(u32(9), utf8("{}")), concatBytes(u32(2), Uint8Array.of(0xff, 0xfe)), concatBytes(u32(2), utf8("{x")), Uint8Array.of(0, 0)];
    for (const payload of layouts) {
      expect(await openRequest(enclave.clientToEnclave, await sealRequest(client.clientToEnclave, 1, payload))).toBeUndefined();
    }
    expect([frameCounter(new Uint8Array(minFrameBytes - 1)), frameCounter(concatBytes(u32(77), new Uint8Array(16)))]).toEqual([undefined, 77]);
  });

  it("refuse a response frame whose first frame has a bad head, and keep FIN only on the frame that has it", async () => {
    const { client, enclave } = await channelBetweenTwoSides();
    const headless = await sealResponseFrame(enclave.enclaveToClient, 1, 0, Uint8Array.of(0x00, 0, 0, 0, 5));
    expect(await openResponseFrame(client.enclaveToClient, 1, 0, headless.slice(6, -2))).toBeUndefined();
    const middle = await sealResponseFrame(enclave.enclaveToClient, 1, 1, encodeResponsePayload(false, undefined, utf8("x")));
    expect(await openResponseFrame(client.enclaveToClient, 1, 1, middle.slice(6, -2))).toMatchObject({ fin: false });
    expect(await openResponseFrame(client.enclaveToClient, 1, 1, "!!")).toBeUndefined();
    expect(responsePayloadOverhead({ status: 200, headers: {} })).toBe(1 + 4 + utf8('{"status":200,"headers":{}}').length);
    expect([maxDataLineCharacters, maxTunnelBody, channelErrorStatuses.counter_replayed]).toEqual([1_398_123, 33_554_452, 409]);
  });
});

describe("bytes", () => {
  it("decode base64url strictly: alphabet, length and unused bits", () => {
    expect(toB64u(Uint8Array.of(0xfb, 0xff))).toBe("-_8");
    expect(fromB64u("-_8")).toEqual(Uint8Array.of(0xfb, 0xff));
    for (const text of ["-_9", "A", "AB=", "A+B/", "A B", "é"]) {
      expect(fromB64u(text)).toBeUndefined();
    }
    expect(fromB64u("")).toEqual(new Uint8Array(0));
  });

  it("encode and decode padded standard base64, refusing missing or misplaced padding", () => {
    const bytes = Uint8Array.of(0xfb, 0xff, 0x01, 0x02);
    expect(toBase64(bytes)).toBe("+/8BAg==");
    expect(fromBase64("+/8BAg==")).toEqual(bytes);
    for (const text of ["+/8BAg", "+/8BAg=", "+/8B=Ag=", "-_8BAg==", "+/8BAh=="]) {
      expect(fromBase64(text)).toBeUndefined();
    }
  });

  it("read and write big-endian integers, compare bytes and decode only valid UTF-8", () => {
    expect([readU32(u32(0xfffffffe), 0), equalBytes(Uint8Array.of(1), Uint8Array.of(1, 2)), equalBytes(Uint8Array.of(1, 2), Uint8Array.of(1, 3))]).toEqual([0xfffffffe, false, false]);
    expect([fromUTF8(utf8("é")), fromUTF8(Uint8Array.of(0xc3))]).toEqual(["é", undefined]);
    expect(randomBytes(16).length).toBe(16);
  });
});

describe("Retry-After", () => {
  it("is whole seconds from the answer's arrival, capped at 60, and nothing else counts", () => {
    expect([retryAtFrom("30", 1_000), retryAtFrom("3600", 1_000), retryAtFrom("0", 1_000), retryAtFrom("99999999999999999999", 0)]).toEqual([31_000, 61_000, 1_000, 60_000]);
    for (const header of [null, "", "1.5", "-5", "+5", " 5", "Wed, 21 Oct 2026 07:28:00 GMT"]) {
      expect(retryAtFrom(header, 1_000)).toBeUndefined();
    }
    expect([retryAfterSeconds(10_500, 10_000), retryAfterSeconds(9_000, 10_000), retryAfterSeconds(13_001, 10_000)]).toEqual(["1", "1", "4"]);
  });
});

describe("TDX report data", () => {
  it("is read from bytes 568 to 632 of the quote, written here at offsets independent of the code", () => {
    const quote = new Uint8Array(632);
    for (let index = 0; index < 64; index += 1) {
      quote[568 + index] = index + 1;
    }
    expect(quoteReportData(quote)).toEqual(Uint8Array.from({ length: 64 }, (_unused, index) => index + 1));
    expect(quoteReportData(new Uint8Array(631))).toBeUndefined();
  });
});
