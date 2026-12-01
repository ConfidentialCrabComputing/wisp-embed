import { fromB64u, fromUTF8, randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { channelIDBytes, channelVersion, nonceBytes } from "@usewisp/embed-protocol/channelConstants";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey, keyHash } from "@usewisp/embed-protocol/channelKeys";
import { reportData } from "@usewisp/embed-protocol/tdxReportData";
import { z } from "zod";
import { readBounded } from "./boundedBody.js";
import { answer } from "./channelResponses.js";
import type { Refusal } from "./channelResponses.js";
import type { ChannelTable } from "./channels.js";
import type { HandshakeGate } from "./handshakeGate.js";
import type { QuoteSource } from "./quoteSource.js";

export interface HandshakeOptions {
  table: ChannelTable;
  quoteSource: QuoteSource;
  gate: HandshakeGate;
}

interface HandshakeRequest {
  nonce: Bytes;
  clientKey: Bytes;
  peerKey: CryptoKey;
}

const maxHandshakeBytes = 4096;

const requestSchema = z.object({ v: z.literal(channelVersion), nonce: z.string(), client_key: z.string() });

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function readHandshake(outer: Request): Promise<HandshakeRequest | undefined> {
  const body = await readBounded(outer.body, maxHandshakeBytes);
  if (typeof body === "string") {
    return undefined;
  }
  const parsed = requestSchema.safeParse(parseJSON(fromUTF8(body) ?? ""));
  if (!parsed.success) {
    return undefined;
  }
  const nonce = fromB64u(parsed.data.nonce);
  const clientKey = fromB64u(parsed.data.client_key);
  if (!nonce || nonce.length !== nonceBytes || !clientKey) {
    return undefined;
  }
  const peerKey = await importPeerKey(clientKey);
  if (!peerKey) {
    return undefined;
  }
  return { nonce, clientKey, peerKey };
}

/*
 * Section 3.2: a fresh key pair and channel ID for every handshake, a quote
 * over the key hash and the client's nonce, then the two channel keys, which
 * with the ID are all the table keeps. The private key goes out of scope with
 * this call. A full table or the handshake gate answers busy before any quote
 * is asked for.
 */
export function createHandshake(options: HandshakeOptions): (outer: Request) => Promise<Response | Refusal> {
  return async (outer) => {
    const request = await readHandshake(outer);
    if (!request) {
      return { code: "bad_handshake" };
    }
    if (!options.table.hasRoom()) {
      return { code: "busy", retryAfter: "1" };
    }
    const decision = options.gate.admit();
    if ("retryAfter" in decision) {
      return { code: "busy", retryAfter: decision.retryAfter };
    }
    try {
      const pair = await generateChannelKeyPair();
      const channelID = randomBytes(channelIDBytes);
      const attestation = await options.quoteSource.quote(reportData(await keyHash(pair.publicKey), request.nonce)).catch(() => undefined);
      if (!attestation) {
        return { code: "attestation_unavailable" };
      }
      const context = { nonce: request.nonce, channelID, clientKey: request.clientKey, enclaveKey: pair.publicKey };
      const keys = await deriveChannelKeys(pair.privateKey, request.peerKey, context, "enclave");
      if (!options.table.add(toB64u(channelID), keys)) {
        return { code: "busy", retryAfter: "1" };
      }
      const body = {
        v: channelVersion,
        channel_id: toB64u(channelID),
        enclave_key: toB64u(pair.publicKey),
        quote: attestation.quote,
        event_log: attestation.eventLog,
        info: { compose_hash: attestation.info.composeHash, app_compose: attestation.info.appCompose },
      };
      return answer(JSON.stringify(body), 200, "application/json");
    } finally {
      decision.release();
    }
  };
}
