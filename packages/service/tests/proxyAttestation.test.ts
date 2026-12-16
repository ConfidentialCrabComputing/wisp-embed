import { COLLATERAL_RETRY_DELAY_MS } from "@usewisp/attestation-schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LogRecord } from "../src/log.js";
import { attestationRoute, cycleTimeoutMs, startProxyAttestation } from "../src/proxyAttestation.js";
import type { ProxyAttestation } from "../src/proxyAttestation.js";
import { releaseMinimumPinsVersion } from "../src/proxyPins.js";
import { defaultProxyAttestation, otherIdentity, otherPinsKey, pinsDocument, recordedAttestation, recordedPCCS, recordedTime, signedPins, tamperedAttestation, testPinsPublicKey } from "./helpers/proxyAttestationFixture.js";

vi.mock("../src/proxyNonce.js", () => ({ proxyNonce: () => recordedAttestation.nonce }));

const loader = vi.hoisted(() => ({ broken: false, verifyThrows: false }));

vi.mock("@usewisp/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@usewisp/attestation-schema")>();
  return {
    ...actual,
    verifyAttestation: (...args: Parameters<typeof actual.verifyAttestation>) => {
      if (loader.verifyThrows) {
        throw new Error("an unexpected bug in the check");
      }
      return actual.verifyAttestation(...args);
    },
    loadDcapVerifyQuote: (pccsURL: string) => {
      const real = actual.loadDcapVerifyQuote(pccsURL);
      return (rawQuote: Uint8Array, signal?: AbortSignal) => {
        if (loader.broken) {
          return Promise.reject(new actual.VerifierLoadError(new Error("the verifier did not load")));
        }
        return real(rawQuote, signal);
      };
    },
  };
});

const proxyURL = "https://proxy.test";
const pinsURL = "https://pins.test/signed-pins.json";
const pccsOrigin = "https://pccs.test";
const settings = { ...defaultProxyAttestation(), pinsURL, pinsPublicKey: testPinsPublicKey, pccsURL: `${pccsOrigin}/tdx/certification/v4` };
const dayMs = 86_400_000;
const collateralRetryWindowMs = 2 * COLLATERAL_RETRY_DELAY_MS;

type Answer = { status: number; body: string } | "fail" | "hang" | ((signal: AbortSignal | null | undefined) => Promise<Response>);

let pinsAnswer: Answer;
let attestationAnswer: Answer;
let pccsStatus: number;
let attestationRequests: number;
let logs: LogRecord[];
let running: ProxyAttestation | undefined;

function respond(url: string, status: number, body: BodyInit, headers: Record<string, string> = {}): Response {
  const response = new Response(body, { status, headers });
  Object.defineProperty(response, "url", { value: url });
  return response;
}

function hanging(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
}

function answer(url: string, chosen: Answer, signal: AbortSignal | null | undefined): Promise<Response> {
  if (chosen === "fail") {
    return Promise.reject(new TypeError("fetch failed"));
  }
  if (chosen === "hang") {
    return hanging(signal);
  }
  if (typeof chosen === "function") {
    return chosen(signal);
  }
  return Promise.resolve(respond(url, chosen.status, chosen.body));
}

function pccs(url: string): Response {
  const entry = recordedPCCS(url.slice(pccsOrigin.length));
  if (!entry || pccsStatus !== 200) {
    return respond(url, pccsStatus, "");
  }
  return respond(url, entry.status, entry.body, entry.headers);
}

function recordedAnswer(): Answer {
  return { status: 200, body: JSON.stringify(recordedAttestation.attestation) };
}

function pins(change: Parameters<typeof pinsDocument>[0] = {}): Answer {
  return { status: 200, body: signedPins(pinsDocument(change)) };
}

function start(): ProxyAttestation {
  running = startProxyAttestation(proxyURL, settings, (record) => logs.push(record));
  return running;
}

function isOpen(attestation: ProxyAttestation): boolean {
  try {
    attestation.assertProxyAttested();
    return true;
  } catch (error) {
    expect(error).toMatchObject({ reason: "modelUnavailable", outcome: "proxyUnattested" });
    return false;
  }
}

function outcomes(): string[] {
  return logs.map((record) => record.outcome);
}

async function verifiedAttestation(): Promise<ProxyAttestation> {
  const attestation = start();
  await attestation.firstCycle;
  expect(isOpen(attestation)).toBe(true);
  return attestation;
}

describe("the proxy attestation cycle", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    vi.setSystemTime(recordedTime());
    pinsAnswer = pins();
    attestationAnswer = recordedAnswer();
    pccsStatus = 200;
    loader.broken = false;
    loader.verifyThrows = false;
    attestationRequests = 0;
    logs = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      let url = String(input);
      if (input instanceof Request) {
        url = input.url;
      }
      if (url === pinsURL) {
        return answer(url, pinsAnswer, init?.signal);
      }
      if (url.startsWith(`${proxyURL}/attestation?nonce=`)) {
        attestationRequests += 1;
        return answer(url, attestationAnswer, init?.signal);
      }
      return Promise.resolve(pccs(url));
    });
  });

  afterEach(() => {
    running?.stop();
    running = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("opens the gate on the recorded quote, logs it once and verifies again every 15 minutes by default", async () => {
    expect([settings.intervalMs, settings.retryMs]).toEqual([900_000, 30_000]);
    const attestation = await verifiedAttestation();
    expect(logs).toEqual([{ route: attestationRoute, status: 200, durationMs: expect.any(Number), outcome: "proxyAttested" }]);
    expect(attestationRequests).toBe(1);
    await vi.advanceTimersByTimeAsync(settings.intervalMs - 1);
    expect(attestationRequests).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attestationRequests).toBe(2);
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    expect(attestationRequests).toBe(3);
    expect(isOpen(attestation)).toBe(true);
    expect(outcomes()).toEqual(["proxyAttested"]);
    expect(vi.mocked(fetch).mock.calls.find(([url]) => url === pinsURL)?.[1]).toMatchObject({ cache: "no-store", redirect: "error" });
    expect(vi.mocked(fetch).mock.calls.find(([url]) => String(url).startsWith(proxyURL))?.[1]).toMatchObject({ redirect: "error" });
  });

  it("closes the gate at once on a refused quote, retries every 30 seconds and opens again on a later verified one", async () => {
    pinsAnswer = pins({ pinSets: otherIdentity() });
    const attestation = start();
    await attestation.firstCycle;
    expect(isOpen(attestation)).toBe(false);
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(attestationRequests).toBe(2);
    expect(isOpen(attestation)).toBe(false);
    pinsAnswer = pins();
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(isOpen(attestation)).toBe(true);
    expect(outcomes()).toEqual(["attestationRefused", "proxyAttested"]);
    expect(logs[0]).toMatchObject({ route: attestationRoute, status: 503 });
  });

  it.each<[string, () => void, string]>([
    ["pins not served", () => (pinsAnswer = { status: 503, body: "down" }), "pinsUnavailable"],
    ["pins unreachable", () => (pinsAnswer = "fail"), "pinsUnavailable"],
    ["pins signed by another key", () => (pinsAnswer = { status: 200, body: signedPins(pinsDocument(), otherPinsKey) }), "pinsInvalid"],
    ["pins that are not an envelope", () => (pinsAnswer = { status: 200, body: "<html>" }), "pinsInvalid"],
    ["pins without issuedAt", () => (pinsAnswer = pins({ issuedAt: undefined })), "pinsInvalid"],
    ["pins issued more than 30 days ago", () => (pinsAnswer = pins({ issuedAt: recordedTime(settings.intervalMs - 30 * dayMs - 1).toISOString() })), "pinsStale"],
    ["pins issued more than 5 minutes ahead", () => (pinsAnswer = pins({ issuedAt: recordedTime(settings.intervalMs + 300_001).toISOString() })), "pinsInvalid"],
    ["pins below the release floor", () => (pinsAnswer = pins({ version: releaseMinimumPinsVersion - 1 })), "pinsRollback"],
    ["pins without an active set", () => (pinsAnswer = pins({ pinSets: pinsDocument().pinSets.map((set) => ({ ...set, active: false })) })), "pinsRevoked"],
    ["a proxy outside a TEE", () => (attestationAnswer = { status: 503, body: JSON.stringify({ error: "attestation_unavailable", mode: "no-tee" }) }), "proxyNoTEE"],
    ["an attestation error", () => (attestationAnswer = { status: 503, body: JSON.stringify({ error: "busy" }) }), "attestationUnreachable"],
    ["an attestation that is not JSON", () => (attestationAnswer = { status: 200, body: "<html>" }), "attestationUnreachable"],
    ["an attestation of the wrong shape", () => (attestationAnswer = { status: 200, body: "{}" }), "attestationUnreachable"],
    ["an event log that is not a string", () => (attestationAnswer = { status: 200, body: JSON.stringify({ ...recordedAttestation.attestation, event_log: [null] }) }), "attestationUnreachable"],
    ["a verifier that does not load", () => (loader.broken = true), "verifierUnavailable"],
    ["an unreachable proxy", () => (attestationAnswer = "fail"), "attestationUnreachable"],
    ["a tampered session signature", () => (attestationAnswer = { status: 200, body: JSON.stringify(tamperedAttestation()) }), "attestationRefused"],
    ["a quote of another identity", () => (pinsAnswer = pins({ pinSets: otherIdentity() })), "attestationRefused"],
    ["Intel collateral not served", () => (pccsStatus = 503), "collateralUnavailable"],
    ["an unexpected error in the check", () => (loader.verifyThrows = true), "attestationCheckFailed"],
  ])("closes the gate after a verified cycle on %s, and recovers on the next valid cycle", async (_label, fail, outcome) => {
    const attestation = await verifiedAttestation();
    fail();
    await vi.advanceTimersByTimeAsync(settings.intervalMs + collateralRetryWindowMs);
    expect(isOpen(attestation)).toBe(false);
    expect(outcomes()).toEqual(["proxyAttested", outcome]);
    pinsAnswer = pins();
    attestationAnswer = recordedAnswer();
    pccsStatus = 200;
    loader.broken = false;
    loader.verifyThrows = false;
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(isOpen(attestation)).toBe(true);
    expect(outcomes()).toEqual(["proxyAttested", outcome, "proxyAttested"]);
  });

  it("keeps a live stream trusted through a check that could not finish, until the last pass is older than the interval plus 60 seconds", async () => {
    const attestation = await verifiedAttestation();
    pinsAnswer = { status: 503, body: "down" };
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    expect(isOpen(attestation)).toBe(false);
    expect(attestation.liveStreamTrusted()).toBe(true);
    await vi.advanceTimersByTimeAsync(cycleTimeoutMs - 1);
    expect(attestation.liveStreamTrusted()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(attestation.liveStreamTrusted()).toBe(false);
    pinsAnswer = pins();
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(attestation.liveStreamTrusted()).toBe(true);
  });

  it.each<[string, () => void]>([
    ["a refused quote", () => (pinsAnswer = pins({ pinSets: otherIdentity() }))],
    ["a proxy outside a TEE", () => (attestationAnswer = { status: 503, body: JSON.stringify({ error: "attestation_unavailable", mode: "no-tee" }) })],
    ["signed pins with no active set", () => (pinsAnswer = pins({ pinSets: pinsDocument().pinSets.map((set) => ({ ...set, active: false })) }))],
  ])("ends the trust of a live stream at once on evidence against the proxy: %s", async (_label, evidence) => {
    const attestation = await verifiedAttestation();
    evidence();
    await vi.advanceTimersByTimeAsync(settings.intervalMs + collateralRetryWindowMs);
    expect(attestation.liveStreamTrusted()).toBe(false);
  });

  it("closes the gate on an unexpected error in the check, but keeps a live stream trusted inside the window of the last pass", async () => {
    const attestation = await verifiedAttestation();
    loader.verifyThrows = true;
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    expect(outcomes()).toEqual(["proxyAttested", "attestationCheckFailed"]);
    expect(isOpen(attestation)).toBe(false);
    expect(attestation.liveStreamTrusted()).toBe(true);
    await vi.advanceTimersByTimeAsync(cycleTimeoutMs);
    expect(attestation.liveStreamTrusted()).toBe(false);
  });

  it("accepts pins issued exactly 30 days before or 5 minutes after now", async () => {
    pinsAnswer = pins({ issuedAt: recordedTime(-30 * dayMs).toISOString() });
    const attestation = start();
    await attestation.firstCycle;
    expect(isOpen(attestation)).toBe(true);
    pinsAnswer = pins({ issuedAt: recordedTime(settings.intervalMs + 300_000).toISOString() });
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    expect(isOpen(attestation)).toBe(true);
    expect(outcomes()).toEqual(["proxyAttested"]);
  });

  it("keeps the highest pins version seen: a signed newer version whose quote fails, then the release floor's version, is a rollback", async () => {
    pinsAnswer = pins({ version: releaseMinimumPinsVersion + 1, pinSets: otherIdentity() });
    const attestation = start();
    await attestation.firstCycle;
    pinsAnswer = pins({ version: releaseMinimumPinsVersion });
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(isOpen(attestation)).toBe(false);
    expect(outcomes()).toEqual(["attestationRefused", "pinsRollback"]);
    pinsAnswer = pins({ version: releaseMinimumPinsVersion + 1 });
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(isOpen(attestation)).toBe(true);
  });

  it("keeps the version of a signed revocation: an older document with active sets is then a rollback", async () => {
    const attestation = await verifiedAttestation();
    pinsAnswer = pins({ version: releaseMinimumPinsVersion + 1, pinSets: pinsDocument().pinSets.map((set) => ({ ...set, active: false })) });
    await vi.advanceTimersByTimeAsync(settings.intervalMs + collateralRetryWindowMs);
    pinsAnswer = pins({ version: releaseMinimumPinsVersion });
    await vi.advanceTimersByTimeAsync(settings.retryMs);
    expect(isOpen(attestation)).toBe(false);
    expect(outcomes()).toEqual(["proxyAttested", "pinsRevoked", "pinsRollback"]);
  });

  it("times out a cycle after 60 seconds, as the verdict it renews ends: the gate closes, its late answer is ignored and no other cycle starts meanwhile", async () => {
    const attestation = await verifiedAttestation();
    let late: (response: Response) => void = () => undefined;
    attestationAnswer = () => new Promise((resolve) => (late = resolve));
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    expect(attestationRequests).toBe(2);
    await vi.advanceTimersByTimeAsync(cycleTimeoutMs - 1);
    expect(isOpen(attestation)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(isOpen(attestation)).toBe(false);
    expect(outcomes()).toEqual(["proxyAttested", "attestationTimedOut"]);
    attestationAnswer = recordedAnswer();
    late(respond(`${proxyURL}/attestation`, 200, JSON.stringify(recordedAttestation.attestation)));
    await vi.advanceTimersByTimeAsync(settings.retryMs - 1);
    expect(isOpen(attestation)).toBe(false);
    expect(attestationRequests).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attestationRequests).toBe(3);
    expect(isOpen(attestation)).toBe(true);
  });

  it("bounds the first cycle by the cycle timeout and aborts its requests", async () => {
    let aborted = false;
    attestationAnswer = (signal) => {
      signal?.addEventListener("abort", () => (aborted = true));
      return hanging(signal);
    };
    const attestation = start();
    let settled = false;
    void attestation.firstCycle.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(cycleTimeoutMs - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect([settled, aborted, isOpen(attestation)]).toEqual([true, true, false]);
    expect(outcomes()).toEqual(["attestationTimedOut"]);
  });

  it("stops: the cycle in flight is aborted, its outcome ignored, the gate closed and nothing scheduled", async () => {
    const attestation = await verifiedAttestation();
    attestationAnswer = "hang";
    await vi.advanceTimersByTimeAsync(settings.intervalMs);
    attestation.stop();
    await vi.advanceTimersByTimeAsync(2 * dayMs);
    expect(isOpen(attestation)).toBe(false);
    expect(attestationRequests).toBe(2);
    expect(outcomes()).toEqual(["proxyAttested"]);
  });

  it("logs no nonce, quote, signature, pins or verifier message", async () => {
    attestationAnswer = { status: 200, body: JSON.stringify(tamperedAttestation()) };
    const attestation = start();
    await attestation.firstCycle;
    const written = JSON.stringify(logs);
    for (const secret of [recordedAttestation.nonce, recordedAttestation.attestation.quote.slice(0, 32), recordedAttestation.attestation.session_sig.slice(2, 34), recordedAttestation.pins[0]?.mrtd ?? "", "signature"]) {
      expect(written).not.toContain(secret);
    }
    expect(Object.keys(logs[0] ?? {}).sort()).toEqual(["durationMs", "outcome", "route", "status"]);
  });
});
