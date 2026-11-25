import { fromBase64, randomBytes, toBase64 } from "@wisp-embed/protocol/channelBytes";
import { COLLATERAL_RETRY_DELAY_MS } from "@confidentialcrabcomputing/attestation-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { embedVerifier } from "../../src/verifyHandshake.js";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import proxyPins from "../fixtures/proxy-signed-pins.json" with { type: "json" };
import { pinsDocument, signedPins, withPins } from "../helpers/attestation.js";
import type { PinsAnswer, PinSet } from "../helpers/attestation.js";
import { recordedCollateral, recordedEvidence, recordedPins } from "../helpers/recordedAttestation.js";
import { otherPrivateKey, testPCCSURL, testPinsKeyID } from "../helpers/trustRoots.js";

const testPCCSBase = testPCCSURL.replace(/\/tdx\/certification\/v4$/, "");

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

const collateral = new Map<string, () => Response | Promise<Response>>();
const sentCollateral: string[] = [];

function urlOf(input: RequestInfo | URL): string {
  if (input instanceof Request) {
    return input.url;
  }
  return String(input);
}

function verifier(pins: string | PinsAnswer) {
  let answer = pins;
  if (typeof answer === "string") {
    const text = answer;
    answer = () => new Response(text, { headers: { "content-type": "application/json" } });
  }
  const served = withPins(async () => new Response(null, { status: 599 }), answer);
  return { verify: embedVerifier(served.fetch).verify, requests: served.requests };
}

function pinsFor(sets: PinSet[], privateKey?: string, keyID?: string | null): Promise<string> {
  return signedPins(pinsDocument(sets), privateKey, keyID);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(recorded.recordedAt));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = urlOf(input);
    if (!url.startsWith(testPCCSBase)) {
      throw new TypeError(`unexpected request: ${url}`);
    }
    init?.signal?.throwIfAborted();
    sentCollateral.push(url);
    const path = url.slice(testPCCSBase.length);
    const hit = recordedCollateral(path);
    if (!hit) {
      throw new TypeError(`unrecorded collateral request: ${url}`);
    }
    const replaced = collateral.get(path.replace(/^\/(?:sgx|tdx)\/certification\/v4/, "").split("?")[0] ?? "");
    let response = new Response(hit.body, { status: hit.status, headers: hit.headers });
    if (replaced) {
      response = await replaced();
    }
    Object.defineProperty(response, "url", { value: url });
    return response;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  collateral.clear();
  sentCollateral.length = 0;
});

describe("the Embed verifier on a recorded attestation of a real TDX machine", () => {
  it("verifies it against signed pins and the recorded collateral, fetching the pins without cache, credentials or referrer", async () => {
    const { verify, requests } = verifier(await pinsFor([recordedPins]));
    expect(await verify(recordedEvidence(), new AbortController().signal)).toBe(true);
    expect(requests.map(({ init }) => [init?.method, init?.cache, init?.credentials, init?.referrerPolicy, init?.redirect])).toEqual([["GET", "no-store", "omit", "no-referrer", "error"]]);
  });

  it("refuses another pinned identity, and pins whose only matching set is inactive", async () => {
    expect(await verifier(await pinsFor([{ ...recordedPins, mrtd: "00".repeat(48) }])).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    expect(await verifier(await signedPins(pinsDocument([], [recordedPins]))).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
  });

  it("stops its quote check before it refuses for lack of active pins, so no collateral request follows the answer", async () => {
    expect(await verifier(await signedPins(pinsDocument([], [recordedPins]))).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    const answered = sentCollateral.length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(sentCollateral.length).toBe(answered);
  });

  it("refuses the proxy's own published pins, which pin this very quote, as published and relabelled with the Embed key ID", async () => {
    expect(await verifier(JSON.stringify(proxyPins)).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    expect(await verifier(JSON.stringify({ ...proxyPins, keyId: testPinsKeyID })).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
  });

  it("refuses pins signed by another key, or carrying another key ID or none", async () => {
    for (const pins of [await pinsFor([recordedPins], otherPrivateKey), await pinsFor([recordedPins], undefined, "embed-old"), await pinsFor([recordedPins], undefined, null)]) {
      expect(await verifier(pins).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    }
  });

  it("refuses pins that are not JSON, not an envelope or not a valid document", async () => {
    const notADocument = await signedPins({ schemaVersion: 2, pinSets: [] });
    for (const pins of ["<html>pins</html>", JSON.stringify({ keyId: testPinsKeyID }), notADocument]) {
      expect(await verifier(pins).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
    }
  });

  it("refuses a key hash or a nonce other than the quote's", async () => {
    const { verify } = verifier(await pinsFor([recordedPins]));
    expect(await verify(recordedEvidence({ expectedKeyHash: randomBytes(32) }), new AbortController().signal)).toBe(false);
    expect(await verify(recordedEvidence({ nonce: randomBytes(32) }), new AbortController().signal)).toBe(false);
  });

  it("refuses, without fetching collateral, a truncated quote", async () => {
    const evidence = recordedEvidence();
    const bytes = fromBase64(evidence.quote) ?? new Uint8Array(0);
    const start = new TextDecoder("latin1").decode(bytes).indexOf("-----BEGIN CERTIFICATE-----");
    const truncated = recordedEvidence({ quote: toBase64(bytes.slice(0, start + 40)) });
    expect(await verifier(await pinsFor([recordedPins])).verify(truncated, new AbortController().signal)).toBe(false);
    expect(vi.mocked(globalThis.fetch).mock.calls.filter(([input]) => urlOf(input).startsWith(testPCCSBase))).toEqual([]);
  });

  it("verifies on a device clock ten minutes behind the TCB Info and QE Identity Intel issued that day", async () => {
    const issued = (part: string) => {
      const document = JSON.parse(recorded.pccs.find((entry) => entry.path.includes(part))?.body ?? "{}") as {
        tcbInfo?: { issueDate: string };
        enclaveIdentity?: { issueDate: string };
      };
      return Date.parse(document.tcbInfo?.issueDate ?? document.enclaveIdentity?.issueDate ?? "");
    };
    vi.setSystemTime(Math.min(issued("/tcb?"), issued("/qe/identity")) - 10 * 60_000);
    expect(await verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), new AbortController().signal)).toBe(true);
  });

  it("refuses a PCK CRL with one byte flipped", async () => {
    const entry = recordedCollateral("/sgx/certification/v4/pckcrl?ca=platform&encoding=der");
    const body = entry?.body.slice() ?? new Uint8Array(0);
    body.set([(body.at(-10) ?? 0) ^ 1], body.length - 10);
    collateral.set("/pckcrl", () => new Response(body, { status: 200, headers: entry?.headers }));
    expect(await verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
  });

  it("refuses collateral one second past its nextUpdate", async () => {
    const tcb = recorded.pccs.find((entry) => entry.path.includes("/tcb?"))?.body ?? "{}";
    vi.setSystemTime(Date.parse((JSON.parse(tcb) as { tcbInfo: { nextUpdate: string } }).tcbInfo.nextUpdate) + 1000);
    expect(await verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), new AbortController().signal)).toBe(false);
  });

  it("throws, as a handshake that did not complete, when the collateral cannot be fetched", async () => {
    collateral.set("/tcb", () => new Response("upstream down", { status: 503 }));
    await expect(verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), new AbortController().signal)).rejects.toThrow();
    collateral.set("/tcb", () => Promise.reject(new TypeError("connection lost")));
    await expect(verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), new AbortController().signal)).rejects.toThrow();
  });

  it("throws when the pins cannot be fetched, answer an error status, break off, or arrive after HANDSHAKE_WAIT", async () => {
    const broken = () => new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("reset")) }));
    const handshake = new AbortController();
    for (const pins of [() => Promise.reject(new TypeError("connection lost")), () => new Response("not found", { status: 404 }), broken]) {
      await expect(verifier(pins).verify(recordedEvidence(), handshake.signal)).rejects.toThrow();
    }
    const text = await pinsFor([recordedPins]);
    let pinsArrived = false;
    const latePins = () => {
      pinsArrived = true;
      return new Response(text);
    };
    await expect(verifier(latePins).verify(recordedEvidence({ late: () => pinsArrived }), handshake.signal)).rejects.toThrow("HANDSHAKE_WAIT");
    handshake.abort(new DOMException("handshake over", "AbortError"));
  });

  it("fetches no pins when HANDSHAKE_WAIT passed or the handshake's signal aborted before verification started", async () => {
    const tooLate = verifier(await pinsFor([recordedPins]));
    await expect(tooLate.verify(recordedEvidence({ late: () => true }), new AbortController().signal)).rejects.toThrow("HANDSHAKE_WAIT");
    const stop = new AbortController();
    stop.abort(new DOMException("deadline", "AbortError"));
    await expect(tooLate.verify(recordedEvidence(), stop.signal)).rejects.toThrow("deadline");
    expect(tooLate.requests).toHaveLength(0);
  });

  it("starts no collateral retry once the handshake's signal aborted after a refused first request", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(recorded.recordedAt));
    const stop = new AbortController();
    let requests = 0;
    collateral.set("/tcb", () => {
      requests += 1;
      stop.abort(new DOMException("deadline", "AbortError"));
      return new Response("upstream down", { status: 503 });
    });
    await expect(verifier(await pinsFor([recordedPins])).verify(recordedEvidence(), stop.signal)).rejects.toThrow("deadline");
    await vi.advanceTimersByTimeAsync(2 * COLLATERAL_RETRY_DELAY_MS);
    expect(requests).toBe(1);
  });

  it("stops with the handshake's signal, and a quote check failing after the pins did is never unhandled", async () => {
    const stop = new AbortController();
    const pending = verifier(() => new Promise<Response>(() => undefined)).verify(recordedEvidence(), stop.signal);
    stop.abort(new DOMException("deadline", "AbortError"));
    await expect(pending).rejects.toThrow("deadline");
    collateral.set("/tcb", () => new Promise<Response>((_resolve, reject) => setTimeout(() => reject(new TypeError("late")), 20)));
    await expect(verifier(() => Promise.reject(new TypeError("pins lost"))).verify(recordedEvidence(), new AbortController().signal)).rejects.toThrow("pins lost");
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
});
