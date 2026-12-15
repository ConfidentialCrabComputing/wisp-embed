import { AttestationFailureReason, AttestationStatus, loadDcapVerifyQuote, verifyAttestation } from "@usewisp/attestation-schema";
import type { AttestationResponse, QuoteVerifyFn } from "@usewisp/attestation-schema";
import { z } from "zod";
import type { LogSink, ProxyCheckOutcome } from "./log.js";
import { proxyNonce } from "./proxyNonce.js";
import { fetchProxyPins, ProxyCheckFailure, releaseMinimumPinsVersion } from "./proxyPins.js";
import { TurnFailure } from "./turnFailure.js";

export interface ProxyAttestationSettings {
  pinsURL: string;
  pinsPublicKey: string;
  pccsURL: string;
  intervalMs: number;
  retryMs: number;
}

export interface ProxyAttestation {
  firstCycle: Promise<void>;
  assertProxyAttested: () => void;
  liveStreamTrusted: () => boolean;
  stop: () => void;
}

const evidenceAgainstProxy: ReadonlySet<ProxyCheckOutcome> = new Set(["attestationRefused", "proxyNoTEE", "pinsRevoked"]);

export const attestationRoute = "proxy attestation";

export const cycleTimeoutMs = 60_000;

const attestationFetchTimeoutMs = 30_000;

const noTEESchema = z.looseObject({ mode: z.literal("no-tee") });

const attestationSchema = z.looseObject({
  quote: z.string(),
  event_log: z.string(),
  signing_address: z.string(),
  session_sig: z.string(),
  info: z.looseObject({ compose_hash: z.string(), app_compose: z.string() }),
});

async function fetchAttestation(proxyURL: string, nonce: string, signal: AbortSignal): Promise<AttestationResponse> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(`${proxyURL}/attestation?nonce=${nonce}`, { redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(attestationFetchTimeoutMs)]) });
    body = await response.json();
  } catch {
    throw new ProxyCheckFailure("attestationUnreachable");
  }
  if (response.status === 503 && noTEESchema.safeParse(body).success) {
    throw new ProxyCheckFailure("proxyNoTEE");
  }
  if (response.status !== 200 || !attestationSchema.safeParse(body).success) {
    throw new ProxyCheckFailure("attestationUnreachable");
  }
  return body as AttestationResponse;
}

function outcomeOf(error: unknown): ProxyCheckOutcome {
  if (error instanceof ProxyCheckFailure) {
    return error.outcome;
  }
  return "attestationCheckFailed";
}

function cycleDeadline(): { expired: Promise<never>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ProxyCheckFailure("attestationTimedOut")), cycleTimeoutMs);
    timer.unref();
  });
  return { expired, clear: () => clearTimeout(timer) };
}

/*
 * Verifies wisp-proxy's quote against its signed pins now and then on a
 * schedule: intervalMs after a verified cycle, retryMs after any other. A
 * cycle fetches the pins, asks the proxy to attest a fresh nonce and checks
 * the answer with the Node verifier and Intel collateral from pccsURL, all
 * within cycleTimeoutMs. Only a verified cycle opens the gate, until
 * intervalMs plus cycleTimeoutMs later on the monotonic clock; every other
 * outcome, a timeout included, closes it at once. A live stream stays trusted
 * over the same window from the last verified cycle, and loses that trust at
 * once only on evidence against the proxy: a refused quote, no TEE, or signed
 * pins with no active set. An unexpected error in the check is not such
 * evidence. A cycle that timed out or ended after stop()
 * changes nothing, and only changes of outcome are logged.
 */
export function startProxyAttestation(proxyURL: string, settings: ProxyAttestationSettings, log: LogSink): ProxyAttestation {
  const quoteCheck = loadDcapVerifyQuote(settings.pccsURL);
  let verifiedUntil = 0;
  let trustedUntil = 0;
  let highestPinsVersion = releaseMinimumPinsVersion;
  let stopped = false;
  let current: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastOutcome: ProxyCheckOutcome | undefined;

  const check = async (signal: AbortSignal): Promise<void> => {
    const pins = await fetchProxyPins(settings.pinsURL, settings.pinsPublicKey, highestPinsVersion, signal);
    highestPinsVersion = Math.max(highestPinsVersion, pins.version);
    if (pins.sets.length === 0) {
      throw new ProxyCheckFailure("pinsRevoked");
    }
    const nonce = proxyNonce();
    const response = await fetchAttestation(proxyURL, nonce, signal);
    const verifyQuote: QuoteVerifyFn = (rawQuote) => quoteCheck(rawQuote, signal);
    const result = await verifyAttestation({ response, nonce, expected: pins.sets }, { verifyQuote });
    if (result.status === AttestationStatus.Verified) {
      return;
    }
    if (result.failureReason === AttestationFailureReason.CollateralUnavailable) {
      throw new ProxyCheckFailure("collateralUnavailable");
    }
    if (result.failureReason === AttestationFailureReason.VerifierError) {
      throw new ProxyCheckFailure("verifierUnavailable");
    }
    throw new ProxyCheckFailure("attestationRefused");
  };

  const settle = (outcome: ProxyCheckOutcome, started: number) => {
    let status = 503;
    let nextMs = settings.retryMs;
    verifiedUntil = 0;
    if (outcome === "proxyAttested") {
      status = 200;
      nextMs = settings.intervalMs;
      verifiedUntil = performance.now() + settings.intervalMs + cycleTimeoutMs;
      trustedUntil = verifiedUntil;
    }
    if (evidenceAgainstProxy.has(outcome)) {
      trustedUntil = 0;
    }
    if (outcome !== lastOutcome) {
      lastOutcome = outcome;
      log({ route: attestationRoute, status, durationMs: Math.round(performance.now() - started), outcome });
    }
    timer = setTimeout(() => void cycle(), nextMs);
    timer.unref();
  };

  const cycle = async (): Promise<void> => {
    const controller = new AbortController();
    current = controller;
    const started = performance.now();
    const deadline = cycleDeadline();
    let outcome: ProxyCheckOutcome = "proxyAttested";
    try {
      await Promise.race([check(controller.signal), deadline.expired]);
    } catch (error) {
      outcome = outcomeOf(error);
    }
    deadline.clear();
    controller.abort();
    if (stopped) {
      return;
    }
    settle(outcome, started);
  };

  return {
    firstCycle: cycle(),
    assertProxyAttested: () => {
      if (performance.now() >= verifiedUntil) {
        throw new TurnFailure("modelUnavailable", "proxyUnattested");
      }
    },
    liveStreamTrusted: () => performance.now() < trustedUntil,
    stop: () => {
      stopped = true;
      verifiedUntil = 0;
      trustedUntil = 0;
      clearTimeout(timer);
      current?.abort();
    },
  };
}
