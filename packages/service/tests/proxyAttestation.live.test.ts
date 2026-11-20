import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { LogRecord } from "../src/log.js";
import { startProxyAttestation } from "../src/proxyAttestation.js";
import { defaultProxyAttestation } from "./helpers/proxyAttestationFixture.js";

const liveProxyURL = process.env.LIVE_PROXY_URL;

async function firstOutcome(proxyURL: string, pinsPublicKey?: string): Promise<{ outcome: string | undefined; open: boolean }> {
  const logs: LogRecord[] = [];
  const settings = { ...defaultProxyAttestation() };
  if (pinsPublicKey) {
    settings.pinsPublicKey = pinsPublicKey;
  }
  const attestation = startProxyAttestation(proxyURL, settings, (record) => logs.push(record));
  await attestation.firstCycle;
  let open = true;
  try {
    attestation.assertProxyAttested();
  } catch {
    open = false;
  }
  attestation.stop();
  return { outcome: logs.at(-1)?.outcome, open };
}

describe.skipIf(liveProxyURL === undefined)("the deployed wisp-proxy's attestation (opt-in: LIVE_PROXY_URL)", () => {
  it("verifies with the default pins, key and PCCS, and refuses pins checked with another key", { timeout: 120_000 }, async () => {
    const proxyURL = liveProxyURL ?? "";
    expect(await firstOutcome(proxyURL)).toEqual({ outcome: "proxyAttested", open: true });
    const otherKey = generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "pem" }).toString();
    expect(await firstOutcome(proxyURL, otherKey)).toEqual({ outcome: "pinsInvalid", open: false });
  });
});
