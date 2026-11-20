import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { embedVerifier } from "../../src/verifyHandshake.js";
import recorded from "../fixtures/proxy-attestation.json" with { type: "json" };
import { recordedEvidence } from "../helpers/recordedAttestation.js";

vi.mock("../../src/embedPins.js", async () => {
  const trust = await import("../helpers/trustRoots.js");
  return { ...trust.mockedEmbedPins, embedPinsURL: `${inject("pinsOrigin")}/embed/signed-pins.json`, embedPCCSURL: `${inject("pccsOrigin")}/tdx/certification/v4` };
});

afterEach(() => {
  vi.useRealTimers();
});

function wasmLoads(): number {
  return performance.getEntriesByType("resource").filter((entry) => entry.name.includes(".wasm")).length;
}

describe("the Embed verifier in Chromium", () => {
  it("verifies the recorded attestation with pins and collateral from two other origins, loading the WebAssembly verifier only then", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(recorded.recordedAt));
    expect(wasmLoads()).toBe(0);
    expect(await embedVerifier((url, init) => fetch(url, init)).verify(recordedEvidence(), new AbortController().signal)).toBe(true);
    expect(wasmLoads()).toBeGreaterThan(0);
    expect([location.origin === inject("pinsOrigin"), location.origin === inject("pccsOrigin")]).toEqual([false, false]);
  });
});
