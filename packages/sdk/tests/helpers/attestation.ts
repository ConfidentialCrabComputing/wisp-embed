import { concatBytes, fromBase64, toBase64, utf8 } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { quoteReportDataOffset } from "@usewisp/embed-protocol/tdxReportData";
import { fromHex, toHex } from "../../../protocol/tests/fixtures/hex.js";
import { testPinsKeyID, testPinsPrivateKey, testPinsURL } from "./trustRoots.js";

export interface PinSet {
  appId: string;
  composeHash: string;
  imageDigest: string;
  mrtd: string;
  keyProvider?: string;
}

export interface Attested {
  quote: string;
  event_log: string;
  info: { compose_hash: string; app_compose: string };
}

const testIdentity = { appID: "e1bed0000000000000000000000000000000c0de", imageDigest: "ab".repeat(32), mrtd: "cd".repeat(48) };

async function digest(algorithm: "SHA-256" | "SHA-384", bytes: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, bytes));
}

function u32le(value: number): Bytes {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, true);
  return bytes;
}

/*
 * A TDX-layout quote and dstack event log that pass every check of the
 * verifier library except Intel's signature, which tests replace: no debug
 * flag, zero owner fields, MRTD and MRCONFIGID from the test identity, RTMR3
 * the replay of the app-id and compose-hash events, and the report data.
 */
export async function attestedQuote(reportData: Bytes): Promise<{ attested: Attested; pins: PinSet }> {
  const appCompose = JSON.stringify({ services: { embed: { image: `ghcr.io/wisp/embed@sha256:${testIdentity.imageDigest}` } } });
  const composeHash = toHex(await digest("SHA-256", utf8(appCompose)));
  const events = [
    { imr: 3, event_type: 134217729, digest: "", event: "app-id", event_payload: testIdentity.appID },
    { imr: 3, event_type: 134217729, digest: "", event: "compose-hash", event_payload: composeHash },
  ];
  let rtmr3: Bytes = new Uint8Array(48);
  for (const event of events) {
    const eventDigest = await digest("SHA-384", concatBytes(u32le(event.event_type), utf8(":"), utf8(event.event), utf8(":"), fromHex(event.event_payload)));
    event.digest = toHex(eventDigest);
    rtmr3 = await digest("SHA-384", concatBytes(rtmr3, eventDigest));
  }
  const body = 48;
  const quote = new Uint8Array(1020);
  quote.set([4, 0, 2, 0, 0x81, 0, 0, 0]);
  quote.set(fromHex(testIdentity.mrtd), body + 136);
  quote.set(concatBytes(new Uint8Array([1]), fromHex(composeHash)), body + 184);
  quote.set(rtmr3, body + 472);
  quote.set(reportData, quoteReportDataOffset);
  return {
    attested: { quote: toBase64(quote), event_log: toBase64(utf8(JSON.stringify(events))), info: { compose_hash: composeHash, app_compose: appCompose } },
    pins: { appId: testIdentity.appID, composeHash, imageDigest: testIdentity.imageDigest, mrtd: testIdentity.mrtd },
  };
}

export function pinsDocument(sets: PinSet[], inactive: PinSet[] = []): unknown {
  return {
    schemaVersion: 1,
    version: 1,
    issuedAt: "2026-11-19T00:00:00.000Z",
    pinSets: [...sets.map((set) => ({ label: "current", active: true, ...set })), ...inactive.map((set) => ({ label: "retired", active: false, ...set }))],
  };
}

export async function signedPins(document: unknown, privateKey = testPinsPrivateKey, keyID: string | null = testPinsKeyID): Promise<string> {
  const key = await crypto.subtle.importKey("pkcs8", fromBase64(privateKey) ?? new Uint8Array(0), { name: "Ed25519" }, false, ["sign"]);
  const payload = utf8(JSON.stringify(document));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, key, payload));
  const envelope: Record<string, string> = { payload: toBase64(payload), signature: toBase64(signature) };
  if (keyID !== null) {
    envelope.keyId = keyID;
  }
  return JSON.stringify(envelope);
}

export type PinsAnswer = (request: { init: RequestInit | undefined }) => Response | Promise<Response>;

export function withPins(inner: typeof fetch, fallback: PinsAnswer) {
  const answers: PinsAnswer[] = [];
  const requests: { init: RequestInit | undefined }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) !== testPinsURL) {
      return inner(input, init);
    }
    const request = { init };
    requests.push(request);
    init?.signal?.throwIfAborted();
    return (answers.shift() ?? fallback)(request);
  };
  return { fetch, answers, requests };
}
