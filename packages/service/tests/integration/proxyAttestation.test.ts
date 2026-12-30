import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServiceConfig } from "../../src/config.js";
import type { ServiceLogRecord } from "../../src/log.js";
import { attestationRoute, cycleTimeoutMs } from "../../src/proxyAttestation.js";
import type { ProxyAttestationSettings } from "../../src/proxyAttestation.js";
import { isTitleRequest } from "../helpers/fakeProxy.js";
import { attestationSettings, defaultProxyAttestation, otherIdentity, pinsDocument, recordedAttestation, recordedTime, signedPins, startAttestationSources, tamperedAttestation } from "../helpers/proxyAttestationFixture.js";
import type { AttestationSources } from "../helpers/proxyAttestationFixture.js";
import { startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

vi.mock("../../src/proxyNonce.js", () => ({ proxyNonce: () => recordedAttestation.nonce }));

let sources: AttestationSources;
let stack: Stack | undefined;
let outcomes: string[];

function collect(record: ServiceLogRecord): void {
  if (record.route === attestationRoute && "outcome" in record) {
    outcomes.push(record.outcome);
  }
}

async function start(change: Partial<ProxyAttestationSettings> = {}, overrides: Partial<ServiceConfig> = {}): Promise<Stack> {
  stack = await startStack({ ...overrides, proxyAttestation: attestationSettings(sources, { retryMs: 100, ...change }) }, collect);
  return stack;
}

function chatRequests(current: Stack): { titles: number; turns: number } {
  const chats = current.fake.requests.filter((request) => request.path === "/v1/chat/completions");
  const titles = chats.filter((request) => isTitleRequest(request.body)).length;
  return { titles, turns: chats.length - titles };
}

async function untilOutcome(outcome: string): Promise<void> {
  await waitFor(() => outcomes.at(-1) === outcome);
}

describe("the service verifying wisp-proxy's attestation", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(recordedTime());
    outcomes = [];
    sources = await startAttestationSources();
  });

  afterEach(async () => {
    await stack?.close();
    stack = undefined;
    await sources.close();
    vi.useRealTimers();
  });

  it("lets Turns and their title through once the recorded quote passes the real Node verifier", async () => {
    const current = await start();
    expect(outcomes).toEqual(["proxyAttested"]);
    expect(await current.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    await waitFor(() => chatRequests(current).titles === 1);
    expect(chatRequests(current).turns).toBe(1);
    expect(sources.requests).toEqual([
      "/signed-pins.json",
      "/pccs/sgx/certification/v4/pckcrl?ca=platform&encoding=der",
      `/pccs/tdx/certification/v4/tcb?fmspc=${recordedAttestation.fmspc}`,
      "/pccs/tdx/certification/v4/qe/identity?update=standard",
      "/pccs/sgx/certification/v4/rootcacrl",
    ]);
  });

  it("sends no model request when the quote fails at startup: the Turn ends failed with modelUnavailable", async () => {
    sources.set({ pins: signedPins(pinsDocument({ pinSets: otherIdentity() })) });
    const current = await start();
    expect(outcomes).toEqual(["attestationRefused"]);
    expect(await current.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(chatRequests(current)).toEqual({ titles: 0, turns: 0 });
  });

  it("closes the gate on a proxy outside a TEE, a tampered session signature, a redirect, pins not served and stale pins, and reopens it on a later valid quote", async () => {
    const current = await start({ intervalMs: 300 });
    const failures: [() => void, string][] = [
      [() => current.fake.set({ attestation: { status: 503, body: { error: "attestation_unavailable", mode: "no-tee" } } }), "proxyNoTEE"],
      [() => current.fake.set({ attestation: { status: 200, body: tamperedAttestation() } }), "attestationRefused"],
      [() => current.fake.set({ attestation: { status: 307, headers: { location: `${current.fake.url}/elsewhere` } } }), "attestationUnreachable"],
      [() => sources.set({ pinsStatus: 503 }), "pinsUnavailable"],
      [() => sources.set({ pins: signedPins(pinsDocument({ issuedAt: recordedTime(-31 * 86_400_000).toISOString() })) }), "pinsStale"],
    ];
    for (const [fail, outcome] of failures) {
      fail();
      await untilOutcome(outcome);
      expect(await current.conversation.sendMessage("Hi"), outcome).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
      expect(chatRequests(current), outcome).toEqual({ titles: 0, turns: 0 });
      current.fake.set({ attestation: { status: 200, body: recordedAttestation.attestation } });
      sources.set({ pins: signedPins(pinsDocument()), pinsStatus: 200 });
      await untilOutcome("proxyAttested");
    }
    expect(await current.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect(chatRequests(current).turns).toBe(1);
    expect(outcomes).toEqual(["proxyAttested", "proxyNoTEE", "proxyAttested", "attestationRefused", "proxyAttested", "attestationUnreachable", "proxyAttested", "pinsUnavailable", "proxyAttested", "pinsStale", "proxyAttested"]);
  });

  it("closes the gate when Intel's collateral is unreachable after a verified cycle", async () => {
    const current = await start({ intervalMs: 300 });
    sources.set({ pccsStatus: 503 });
    await untilOutcome("collateralUnavailable");
    expect(await current.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(chatRequests(current)).toEqual({ titles: 0, turns: 0 });
    sources.set({ pccsStatus: 200 });
    await untilOutcome("proxyAttested");
    expect(await current.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    expect(chatRequests(current).turns).toBe(1);
  });

  it("stops the background title POST of an exchange that completed after the gate closed", async () => {
    const current = await start({ intervalMs: 200 }, { stallTimeoutMs: 10_000 });
    current.fake.set({
      responder: async () => {
        sources.set({ pins: signedPins(pinsDocument({ pinSets: otherIdentity() })) });
        await untilOutcome("attestationRefused");
        return undefined;
      },
    });
    expect(await current.conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(chatRequests(current)).toEqual({ titles: 0, turns: 1 });
  });

  it("refuses the POST once the verified verdict is older than the interval and one cycle timeout", async () => {
    vi.useFakeTimers({ toFake: ["Date", "performance"] });
    vi.setSystemTime(recordedTime());
    const current = await start();
    expect(outcomes).toEqual(["proxyAttested"]);
    vi.advanceTimersByTime(defaultProxyAttestation().intervalMs + cycleTimeoutMs);
    vi.setSystemTime(recordedTime());
    expect(await current.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
    expect(chatRequests(current)).toEqual({ titles: 0, turns: 0 });
  });
});
