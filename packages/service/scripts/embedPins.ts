/**
 * The Embed pins of a deploy, in two steps the deploy workflow runs:
 *
 *   tsx scripts/embedPins.ts capture --attestation <phala attestation json>
 *        --app-id <hex> --compose-hash <hex> --image-digest <sha256:hex> --out pinset.json
 *   tsx scripts/embedPins.ts sign --pinset pinset.json --key-env EMBED_PINS_PRIVATE_KEY
 *        --out embed-signed-pins.json
 *
 * capture reads what Phala's CVM attestation API returns for the silent
 * instance and runs the shared verifier over it: Intel signature, RTMR3
 * replay, mr_config_id, compose hash. The silent service answers no request,
 * so this quote carries no nonce of ours: the verifier is given the quote's
 * own report data, and freshness is not proven. What makes that safe is that
 * the application id, the compose hash and the image digest must equal the
 * values the deploy already holds (the contract record, the allowed hash, the
 * built image); only MRTD and the key provider are taken from the quote alone.
 *
 * sign stamps `version` with the Unix time, so a retry after a refused or
 * uncertain PUT signs a newer file, and refuses anything but one active set.
 */
import { createPrivateKey, createPublicKey, sign as ed25519Sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  AttestationStatus,
  loadDcapVerifyQuote,
  parseExpectedDocument,
  verifyAttestation,
  verifySignedExpectedDocument,
  type QuoteVerifyFn,
} from "@confidentialcrabcomputing/attestation-schema";
import { embedPinsKeyID } from "../../sdk/src/embedPins.js";

const quoteHeaderLength = 48;
const reportDataOffset = quoteHeaderLength + 520;

export interface PinSet {
  label: string;
  active: true;
  appId: string;
  composeHash: string;
  imageDigest: string;
  mrtd: string;
  keyProvider: string;
}

interface PhalaAttestation {
  app_certificates: { quote: string | null }[];
  tcb_info: { event_log: unknown[]; app_compose: string };
}

function bare(value: string): string {
  return value.trim().replace(/^0x/i, "").replace(/^sha256:/i, "").toLowerCase();
}

export async function capturePinSet(
  attestation: PhalaAttestation,
  expected: { appId: string; composeHash: string; imageDigest: string },
  verifyQuote: QuoteVerifyFn,
): Promise<PinSet> {
  const quote = attestation.app_certificates.find((certificate) => certificate.quote)?.quote;
  if (!quote) {
    throw new Error("the attestation carries no quote");
  }
  const reportData = Buffer.from(quote, "hex").subarray(reportDataOffset, reportDataOffset + 64);
  const appCompose = attestation.tcb_info.app_compose;
  // The verifier recomputes the compose hash from app_compose; the pins below
  // are compared with the caller's hash, so no claimed hash is trusted here.
  const result = await verifyAttestation(
    {
      response: { quote, event_log: JSON.stringify(attestation.tcb_info.event_log), info: { app_compose: appCompose, compose_hash: expected.composeHash } },
      nonce: reportData.subarray(32).toString("hex"),
      reportDataBinding: new Uint8Array(reportData.subarray(0, 32)),
      // Every pin but the two read from the quote; the match below fills them.
      expected: [],
    },
    { verifyQuote },
  );
  // With no pins given, a quote that passes every check ends at the pin match.
  if (result.status !== AttestationStatus.Failed || result.failureReason !== "measurement_mismatch") {
    throw new Error(`the quote failed verification: ${result.reason ?? result.status}`);
  }
  const measured = result.measurements;
  const checks: [string, string | undefined, string][] = [
    ["application id", measured.appId, expected.appId],
    ["compose hash", measured.composeHash, expected.composeHash],
    ["image digest", measured.imageDigest, expected.imageDigest],
  ];
  for (const [name, got, want] of checks) {
    if (got === undefined || bare(got) !== bare(want)) {
      throw new Error(`the instance's ${name} is ${got ?? "missing"}, the deploy expects ${bare(want)}`);
    }
  }
  if (new Set([...appCompose.matchAll(/@sha256:[0-9a-f]{64}/gi)].map((match) => match[0].toLowerCase())).size !== 1) {
    throw new Error("the compose must name exactly one image digest");
  }
  if (!measured.mrtd || !measured.keyProvider) {
    throw new Error("the quote carries no MRTD or no key provider");
  }
  return {
    label: "current",
    active: true,
    appId: bare(expected.appId),
    composeHash: bare(expected.composeHash),
    imageDigest: bare(expected.imageDigest),
    mrtd: bare(measured.mrtd),
    keyProvider: bare(measured.keyProvider),
  };
}

export function signPinSet(pinSet: PinSet, privateKeyPem: string, now: Date): { payload: string; signature: string; keyId: string } {
  const document = { schemaVersion: 1, version: Math.floor(now.getTime() / 1000), issuedAt: now.toISOString(), pinSets: [pinSet] };
  if (parseExpectedDocument(document).pinSets.filter((set) => set.active).length !== 1) {
    throw new Error("the pins must have exactly one active set");
  }
  const bytes = Buffer.from(JSON.stringify(document));
  const key = createPrivateKey(privateKeyPem);
  const envelope = { payload: bytes.toString("base64"), signature: ed25519Sign(null, bytes, key).toString("base64"), keyId: embedPinsKeyID };
  // What the SDK does with it, with the public half of the same key.
  verifySignedExpectedDocument(envelope, createPublicKey(key).export({ type: "spki", format: "pem" }).toString());
  return envelope;
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      attestation: { type: "string" },
      "app-id": { type: "string" },
      "compose-hash": { type: "string" },
      "image-digest": { type: "string" },
      pinset: { type: "string" },
      "key-env": { type: "string" },
      pccs: { type: "string", default: "https://pccs.phala.network/tdx/certification/v4" },
      out: { type: "string" },
    },
  });
  const need = (name: keyof typeof values): string => {
    const value = values[name];
    if (!value) {
      throw new Error(`--${name} is required`);
    }
    return value;
  };
  if (positionals[0] === "capture") {
    const attestation = JSON.parse(readFileSync(need("attestation"), "utf8")) as PhalaAttestation;
    const expected = { appId: need("app-id"), composeHash: need("compose-hash"), imageDigest: need("image-digest") };
    const pinSet = await capturePinSet(attestation, expected, loadDcapVerifyQuote(need("pccs")));
    writeFileSync(need("out"), `${JSON.stringify(pinSet, null, 2)}\n`);
    console.log(JSON.stringify(pinSet, null, 2));
  } else if (positionals[0] === "sign") {
    const pinSet = JSON.parse(readFileSync(need("pinset"), "utf8")) as PinSet;
    const pem = process.env[need("key-env")];
    if (!pem) {
      throw new Error(`${need("key-env")} is empty`);
    }
    const envelope = signPinSet(pinSet, pem, new Date());
    writeFileSync(need("out"), `${JSON.stringify(envelope)}\n`);
    console.log(`signed pins version ${JSON.parse(Buffer.from(envelope.payload, "base64").toString()).version}`);
  } else {
    throw new Error("usage: embedPins.ts capture|sign ...");
  }
}

if (process.argv[1]?.endsWith("embedPins.ts")) {
  await main();
}
