import { SignedEnvelopeSchema, verifySignedExpectedDocument } from "@confidentialcrabcomputing/attestation-schema";
import type { ExpectedDocument, ExpectedPinSet } from "@confidentialcrabcomputing/attestation-schema";
import type { ProxyCheckOutcome } from "./log.js";

export const releaseMinimumPinsVersion = 23;

const pinsFetchTimeoutMs = 10_000;

const maxPinsAgeMs = 30 * 24 * 60 * 60 * 1000;

const maxPinsFutureSkewMs = 5 * 60 * 1000;

export class ProxyCheckFailure extends Error {
  constructor(readonly outcome: Exclude<ProxyCheckOutcome, "proxyAttested">) {
    super(outcome);
  }
}

export interface ProxyPins {
  sets: ExpectedPinSet[];
  version: number;
}

async function pinsText(pinsURL: string, signal: AbortSignal): Promise<string> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(pinsURL, { cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(pinsFetchTimeoutMs)]) });
    text = await response.text();
  } catch {
    throw new ProxyCheckFailure("pinsUnavailable");
  }
  if (response.status !== 200) {
    throw new ProxyCheckFailure("pinsUnavailable");
  }
  return text;
}

function signedDocument(text: string, publicKey: string): ExpectedDocument {
  try {
    return verifySignedExpectedDocument(SignedEnvelopeSchema.parse(JSON.parse(text)), publicKey);
  } catch {
    throw new ProxyCheckFailure("pinsInvalid");
  }
}

function checkIssuedAt(issuedAt: string | undefined): void {
  if (issuedAt === undefined) {
    throw new ProxyCheckFailure("pinsInvalid");
  }
  const age = Date.now() - Date.parse(issuedAt);
  if (age > maxPinsAgeMs) {
    throw new ProxyCheckFailure("pinsStale");
  }
  if (age < -maxPinsFutureSkewMs) {
    throw new ProxyCheckFailure("pinsInvalid");
  }
}

export async function fetchProxyPins(pinsURL: string, publicKey: string, floor: number, signal: AbortSignal): Promise<ProxyPins> {
  const document = signedDocument(await pinsText(pinsURL, signal), publicKey);
  checkIssuedAt(document.issuedAt);
  if (document.version < floor) {
    throw new ProxyCheckFailure("pinsRollback");
  }
  const sets = document.pinSets.filter((set) => set.active);
  if (sets.length === 0) {
    throw new ProxyCheckFailure("pinsInvalid");
  }
  return { sets, version: document.version };
}
