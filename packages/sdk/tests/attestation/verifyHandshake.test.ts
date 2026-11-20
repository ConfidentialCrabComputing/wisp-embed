import { randomBytes } from "@wisp-embed/protocol/channelBytes";
import { COLLATERAL_RETRY_DELAY_MS } from "@confidentialcrabcomputing/attestation-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { embedVerifier } from "../../src/verifyHandshake.js";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import proxyPins from "../fixtures/proxy-signed-pins.json" with { type: "json" };
import { pinsDocument, signedPins, withPins } from "../helpers/attestation.js";
import type { PinsAnswer, PinSet } from "../helpers/attestation.js";
import { recordedEvidence, recordedPins } from "../helpers/recordedAttestation.js";
import { otherPrivateKey, testPCCSURL, testPinsKeyID } from "../helpers/trustRoots.js";

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

const realFetch = globalThis.fetch;
const collateral = new Map<string, () => Response | Promise<Response>>();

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
    if (!url.startsWith(testPCCSURL)) {
      return realFetch(input, init);
    }
    const hit = recorded.responses.find((response) => response.url.endsWith(url.slice(testPCCSURL.length)));
    const replaced = collateral.get(url.slice(testPCCSURL.length).split("?")[0] ?? "");
    const headers = Object.entries(hit?.headers ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string");
    let response = new Response(hit?.body ?? "", { status: hit?.status ?? 404, headers });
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

  it("refuses collateral past its nextUpdate", async () => {
    vi.setSystemTime(new Date("2026-12-20T00:00:00Z"));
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
    for (const pins of [() => Promise.reject(new TypeError("connection lost")), () => new Response("not found", { status: 404 }), broken]) {
      await expect(verifier(pins).verify(recordedEvidence(), new AbortController().signal)).rejects.toThrow();
    }
    const text = await pinsFor([recordedPins]);
    let pinsArrived = false;
    const latePins = () => {
      pinsArrived = true;
      return new Response(text);
    };
    await expect(verifier(latePins).verify(recordedEvidence({ late: () => pinsArrived }), new AbortController().signal)).rejects.toThrow("HANDSHAKE_WAIT");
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
