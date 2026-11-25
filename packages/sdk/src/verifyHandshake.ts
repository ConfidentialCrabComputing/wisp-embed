import { fromBase64 } from "@wisp-embed/protocol/channelBytes";
import type { Bytes } from "@wisp-embed/protocol/channelBytes";
import type { ExpectedPinSet, QuoteVerification } from "@confidentialcrabcomputing/attestation-schema";
import type { AttestationEvidence, Verifier } from "./channelHandshake.js";
import { abortable, isRecord, parseJSON } from "./channelService.js";
import type { ServiceSettings } from "./channelService.js";
import { embedPCCSURL, embedPinsKeyID, embedPinsPublicKey, embedPinsURL } from "./embedPins.js";

type AttestationSchema = typeof import("@confidentialcrabcomputing/attestation-schema");

let schemaLoad: Promise<AttestationSchema> | undefined;

function loadSchema(): Promise<AttestationSchema> {
  schemaLoad ??= import("@confidentialcrabcomputing/attestation-schema").catch((error: unknown) => {
    schemaLoad = undefined;
    throw error;
  });
  return schemaLoad;
}

function hex(bytes: Bytes): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function stopIfLate(evidence: AttestationEvidence): void {
  if (evidence.late()) {
    throw new Error("HANDSHAKE_WAIT passed during verification");
  }
}

async function pinsText(fetcher: ServiceSettings["fetch"], signal: AbortSignal): Promise<string> {
  const response = await fetcher(embedPinsURL, { method: "GET", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", signal });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The Embed pins answered ${response.status}`);
  }
  return response.text();
}

function activePinSets(schema: AttestationSchema, text: string): ExpectedPinSet[] {
  const envelope = parseJSON(text);
  if (!isRecord(envelope) || envelope.keyId !== embedPinsKeyID) {
    return [];
  }
  try {
    return schema.verifySignedExpectedDocument(envelope, schema.toEd25519PublicKeyPem(embedPinsPublicKey)).pinSets.filter((set) => set.active);
  } catch {
    return [];
  }
}

/*
 * Check 2 of section 3.4 with the Embed service's pins and collateral from
 * pins-worker. The pins fetch starts first; the verifier library loads on
 * the first call, and the quote check starts beside the pins fetch, each
 * with a rejection handler so neither can reject unhandled. The handshake's
 * signal, aborted by its timer, stops the quote check between its stages,
 * and HANDSHAKE_WAIT is compared on the wall clock before each step here,
 * so none of them starts after it. Before verify settles, it stops the
 * quote check and waits for its end, so no collateral request continues
 * after a refusal or a failure.
 * Whatever did not complete (the library not loading, the pins
 * or the collateral not fetched, HANDSHAKE_WAIT passed) throws, which the
 * handshake reports as channelFailed; anything that completed and does not
 * verify is false.
 */
export function embedVerifier(fetcher: ServiceSettings["fetch"]): Verifier {
  return {
    verify: async (evidence: AttestationEvidence, signal: AbortSignal) => {
      signal.throwIfAborted();
      stopIfLate(evidence);
      const pins = pinsText(fetcher, signal);
      void pins.catch(() => undefined);
      const schema = await abortable(loadSchema(), signal);
      stopIfLate(evidence);
      const rawQuote = fromBase64(evidence.quote);
      if (!rawQuote) {
        return false;
      }
      const stopCheck = new AbortController();
      const quoteCheck = schema.loadDcapVerifyQuote(embedPCCSURL)(rawQuote, AbortSignal.any([signal, stopCheck.signal]));
      const checkEnded = quoteCheck.then(
        () => undefined,
        () => undefined,
      );
      try {
        const pinsBody = await abortable(pins, signal);
        stopIfLate(evidence);
        const expected = activePinSets(schema, pinsBody);
        if (expected.length === 0) {
          return false;
        }
        let verification: QuoteVerification | undefined;
        let failure: unknown;
        try {
          verification = await abortable(quoteCheck, signal);
        } catch (error) {
          if (signal.aborted || schema.isCollateralFetchError(error) || schema.isVerifierLoadError(error)) {
            throw error;
          }
          failure = error;
        }
        stopIfLate(evidence);
        const result = await schema.verifyAttestation(
          {
            response: { quote: evidence.quote, event_log: evidence.eventLog, info: { compose_hash: evidence.info.composeHash, app_compose: evidence.info.appCompose } },
            nonce: hex(evidence.nonce),
            expected,
            reportDataBinding: evidence.expectedKeyHash,
          },
          {
            verifyQuote: async () => {
              if (verification === undefined) {
                throw failure;
              }
              return verification;
            },
          },
        );
        return result.status === schema.AttestationStatus.Verified;
      } finally {
        stopCheck.abort();
        await checkEnded;
      }
    },
  };
}
