import { equalBytes, fromB64u, fromBase64, randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { channelIDBytes, channelVersion, handshakePath, handshakeWaitMs, nonceBytes } from "@usewisp/embed-protocol/channelConstants";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey, keyHash } from "@usewisp/embed-protocol/channelKeys";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { retryAtFrom } from "@usewisp/embed-protocol/channelRetryAfter";
import { quoteReportData } from "@usewisp/embed-protocol/tdxReportData";
import { withRetryAt } from "./channelFailure.js";
import type { HandshakeFailure } from "./channelFailure.js";
import { abortable, boundedText, isRecord, outerRequest, parseJSON } from "./channelService.js";
import type { ServiceSettings } from "./channelService.js";

const maxAnswerBytes = 1_048_576;

export interface ComposeInfo {
  composeHash: string;
  appCompose: string;
}

export interface AttestationEvidence {
  quote: string;
  eventLog: string;
  info: ComposeInfo;
  expectedKeyHash: Bytes;
  nonce: Bytes;
  late: () => boolean;
}

export interface Verifier {
  verify: (evidence: AttestationEvidence, signal: AbortSignal) => Promise<boolean>;
}

export interface HandshakeSettings extends ServiceSettings {
  verification: "off" | Verifier;
}

export interface EstablishedChannel {
  channelID: string;
  keys: ChannelKeys;
  createdAt: number;
}

interface CheckedAnswer {
  channelID: Bytes;
  enclaveKey: Bytes;
  peerKey: CryptoKey;
  quote: string;
  eventLog: string;
  info: ComposeInfo;
}

export function handshakeBody(nonce: Bytes, clientKey: Bytes): string {
  return JSON.stringify({ v: channelVersion, nonce: toB64u(nonce), client_key: toB64u(clientKey) });
}

async function checkedAnswer(text: string): Promise<CheckedAnswer | undefined> {
  const body = parseJSON(text);
  if (!isRecord(body) || body.v !== channelVersion || typeof body.channel_id !== "string" || typeof body.enclave_key !== "string") {
    return undefined;
  }
  const { quote, event_log: eventLog, info } = body;
  if (typeof quote !== "string" || typeof eventLog !== "string" || !isRecord(info) || typeof info.compose_hash !== "string" || typeof info.app_compose !== "string") {
    return undefined;
  }
  const channelID = fromB64u(body.channel_id);
  const enclaveKey = fromB64u(body.enclave_key);
  const peerKey = enclaveKey && (await importPeerKey(enclaveKey));
  if (channelID?.length !== channelIDBytes || !enclaveKey || !peerKey) {
    return undefined;
  }
  return { channelID, enclaveKey, peerKey, quote, eventLog, info: { composeHash: info.compose_hash, appCompose: info.app_compose } };
}

function reportDataMatches(quote: string, expectedKeyHash: Bytes, nonce: Bytes): boolean {
  const decoded = fromBase64(quote);
  const data = decoded && quoteReportData(decoded);
  return data !== undefined && equalBytes(data.subarray(32), nonce) && equalBytes(data.subarray(0, 32), expectedKeyHash);
}

/*
 * Makes one handshake (section 3): a fresh nonce and key pair, the answer's
 * checks, then verification, off or by the Verifier. HANDSHAKE_WAIT, counted
 * from sending, bounds the whole attempt: a timer aborts whatever is in
 * flight (the request, the answer's body, the Verifier) and a late result is
 * ignored, and the wall clock is compared once the answer passed its checks,
 * by the Verifier when the pins arrive, and once verification ended, since
 * timers stop while a device sleeps. A complete 200 that fails a check is a
 * verification failure however late it comes; anything that did not
 * complete is channelFailed, carrying the retry time the answer gave,
 * whatever its status, read once when it arrived. Only a 200's body is
 * read, up to 1 MiB.
 */
export async function handshake(settings: HandshakeSettings, closing: AbortSignal): Promise<EstablishedChannel | HandshakeFailure> {
  const attempt = new AbortController();
  const signal = AbortSignal.any([attempt.signal, closing]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryAt: number | undefined;
  try {
    const keyPair = await generateChannelKeyPair();
    const nonce = randomBytes(nonceBytes);
    const sentAt = settings.now();
    timer = setTimeout(() => attempt.abort(), handshakeWaitMs);
    const late = () => settings.now() - sentAt > handshakeWaitMs;
    const response = await abortable(settings.fetch(`${settings.origin}${handshakePath}`, outerRequest("application/json", handshakeBody(nonce, keyPair.publicKey), signal)), signal);
    const arrivedAt = settings.now();
    retryAt = retryAtFrom(response.headers.get("retry-after"), arrivedAt);
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => undefined);
      return withRetryAt("channelFailed", retryAt);
    }
    const text = await boundedText(response.body, maxAnswerBytes, signal);
    const answer = await checkedAnswer(text);
    if (!answer) {
      return { failure: "attestationFailed" };
    }
    if (late()) {
      return withRetryAt("channelFailed", retryAt);
    }
    const expectedKeyHash = await keyHash(answer.enclaveKey);
    let verified: boolean;
    if (settings.verification === "off") {
      verified = reportDataMatches(answer.quote, expectedKeyHash, nonce);
    } else {
      verified = await abortable(settings.verification.verify({ quote: answer.quote, eventLog: answer.eventLog, info: answer.info, expectedKeyHash, nonce, late }, signal), signal);
    }
    if (late()) {
      return withRetryAt("channelFailed", retryAt);
    }
    if (!verified) {
      return { failure: "attestationFailed" };
    }
    const keys = await deriveChannelKeys(keyPair.privateKey, answer.peerKey, { nonce, channelID: answer.channelID, clientKey: keyPair.publicKey, enclaveKey: answer.enclaveKey }, "client");
    return { channelID: toB64u(answer.channelID), keys, createdAt: sentAt };
  } catch {
    return withRetryAt("channelFailed", retryAt);
  } finally {
    clearTimeout(timer);
    attempt.abort();
  }
}
