import { afterEach, describe, expect, it, vi } from "vitest";
import type { AttestationEvidence } from "../../src/channelHandshake.js";
import { embedVerifier } from "../../src/verifyHandshake.js";
import { attestedQuote, pinsDocument, signedPins, withPins } from "../helpers/attestation.js";

const library = vi.hoisted(() => ({ quoteCheck: async (): Promise<{ status: string }> => ({ status: "UpToDate" }) }));

vi.mock("../../src/embedPins.js", async () => (await import("../helpers/trustRoots.js")).mockedEmbedPins);

vi.mock("@confidentialcrabcomputing/attestation-schema", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@confidentialcrabcomputing/attestation-schema")>();
  return { ...actual, loadDcapVerifyQuote: () => () => library.quoteCheck() };
});

afterEach(() => {
  library.quoteCheck = async () => ({ status: "UpToDate" });
});

async function attempt(): Promise<boolean> {
  const reportData = new Uint8Array(64).fill(7);
  const { attested, pins } = await attestedQuote(reportData);
  const served = withPins(async () => new Response(null, { status: 599 }), async () => new Response(await signedPins(pinsDocument([pins]))));
  const evidence: AttestationEvidence = {
    quote: attested.quote,
    eventLog: attested.event_log,
    info: { composeHash: attested.info.compose_hash, appCompose: attested.info.app_compose },
    expectedKeyHash: reportData.slice(0, 32),
    nonce: reportData.slice(32),
    late: () => false,
  };
  return embedVerifier(served.fetch).verify(evidence, new AbortController().signal);
}

describe("the Embed verifier's quote check", () => {
  it("accepts a synthetic quote once Intel's check passes, as every sealed round trip of these tests relies on", async () => {
    expect(await attempt()).toBe(true);
  });

  it("makes a verifier that did not load or collateral that could not be fetched a handshake that did not complete", async () => {
    const { VerifierLoadError, CollateralFetchError } = await import("@confidentialcrabcomputing/attestation-schema");
    library.quoteCheck = () => Promise.reject(new VerifierLoadError(new Error("Failed to fetch dynamically imported module")));
    await expect(attempt()).rejects.toBeInstanceOf(VerifierLoadError);
    library.quoteCheck = () => Promise.reject(new CollateralFetchError("https://pccs.test/tcb", new Error("status 500")));
    await expect(attempt()).rejects.toBeInstanceOf(CollateralFetchError);
  });

  it("makes an invalid signature, an outdated TCB and anything unclassified a failed verification", async () => {
    for (const quoteCheck of [() => Promise.reject(new Error("invalid quote signature")), () => Promise.resolve({ status: "OutOfDate" }), () => Promise.reject("not even an Error")]) {
      library.quoteCheck = quoteCheck;
      expect(await attempt()).toBe(false);
    }
  });
});
