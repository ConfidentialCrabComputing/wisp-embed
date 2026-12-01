import { concatBytes, fromB64u, fromUTF8, randomBytes, readU32, toB64u, toBase64, utf8 } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { channelErrorStatuses, maxEventPlaintext } from "@usewisp/embed-protocol/channelConstants";
import type { ChannelErrorCode } from "@usewisp/embed-protocol/channelConstants";
import { encodeResponsePayload, openRequest, responsePayloadOverhead, sealResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import type { RequestHead, ResponseHead } from "@usewisp/embed-protocol/channelFrames";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey, keyHash } from "@usewisp/embed-protocol/channelKeys";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { seal } from "@usewisp/embed-protocol/channelSeal";
import type { Attested } from "./attestation.js";

export interface Recorded {
  path: string;
  url: string;
  method?: string;
  headers: Record<string, string>;
  credentials?: RequestCredentials;
  referrerPolicy?: ReferrerPolicy;
  redirect?: RequestRedirect;
  cache?: RequestCache;
  body: Bytes;
}

export interface QuoteOptions {
  nonce?: Bytes;
  keyHash?: Bytes;
  length?: number;
}

export interface HandshakeCall {
  nonce: Bytes;
  clientKey: Bytes;
  signal: AbortSignal;
  answer: (quote?: QuoteOptions) => Promise<Record<string, unknown>>;
}

export interface InnerResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: Bytes | string;
}

export interface TunnelCall {
  channelID: string;
  counter: number;
  head: RequestHead;
  body: Bytes;
  signal: AbortSignal;
  frames: (inner: InnerResponse, chunkSize?: number) => Promise<string[]>;
  event: (seq: number, payload: Bytes) => Promise<string>;
  sealed: (seq: number, plaintext: Bytes) => Promise<string>;
}

export type HandshakeScript = (call: HandshakeCall) => Response | Promise<Response>;
export type TunnelScript = (call: TunnelCall) => Response | Promise<Response>;

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function channelError(code: ChannelErrorCode, headers: Record<string, string> = {}): Response {
  return jsonResponse({ error: code }, channelErrorStatuses[code], headers);
}

export function eventStream(body: string | ReadableStream<Uint8Array>): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

export function pushStream() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const state = { cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    start: (opened) => {
      controller = opened;
    },
    cancel: () => {
      state.cancelled = true;
    },
  });
  return {
    stream,
    state,
    push: (text: string) => controller?.enqueue(utf8(text)),
    end: () => controller?.close(),
    fail: () => controller?.error(new TypeError("connection reset")),
  };
}

export function hang(signal: AbortSignal): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

export function tdxQuote(reportData: Bytes, length = 1024): Bytes {
  const quote = new Uint8Array(Math.max(length, 632));
  quote.set([4, 0, 2, 0, 0x81, 0, 0, 0]);
  quote.set(reportData, 568);
  return quote.slice(0, length);
}

function bytesOf(body: unknown): Bytes {
  if (typeof body === "string") {
    return utf8(body);
  }
  if (body instanceof Uint8Array) {
    return new Uint8Array(body);
  }
  return new Uint8Array(0);
}

function rejectOnAbort(answer: Promise<Response>, signal: AbortSignal): Promise<Response> {
  return Promise.race([answer, hang(signal)]);
}

async function framesOf(keys: ChannelKeys, counter: number, inner: InnerResponse, chunkSize: number | undefined): Promise<string[]> {
  const head: ResponseHead = { status: inner.status ?? 200, headers: inner.headers ?? { "content-type": "application/json" } };
  const body = bytesOf(inner.body);
  const lines: string[] = [];
  let offset = 0;
  for (let seq = 0; ; seq += 1) {
    let frameHead: ResponseHead | undefined;
    if (seq === 0) {
      frameHead = head;
    }
    const room = chunkSize ?? maxEventPlaintext - 4 - responsePayloadOverhead(frameHead);
    const part = body.subarray(offset, offset + room);
    offset += part.length;
    const fin = offset >= body.length;
    lines.push(await sealResponseFrame(keys.enclaveToClient, counter, seq, encodeResponsePayload(fin, frameHead, part)));
    if (fin) {
      return lines;
    }
  }
}

const honestHandshake: HandshakeScript = async (call) => jsonResponse(await call.answer());

export const echo: TunnelScript = async (call) => eventStream((await call.frames({ body: JSON.stringify({ ...call.head, body: fromUTF8(call.body) }) })).join(""));

interface EnclaveOptions {
  attest?: (reportData: Bytes) => Promise<Attested>;
}

/*
 * An in-process Embed service built from the protocol primitives, given to
 * a channel as its fetch. It answers handshakes with a TDX-layout quote
 * (report data at byte 568, base64 like the proxy), or the attestation its
 * options build over the report data, and opens tunnel frames,
 * then lets the next queued script answer; with no script queued it answers
 * honestly and echoes the inner request. Every request is recorded.
 */
export function fakeEnclave(options: EnclaveOptions = {}) {
  const requests: Recorded[] = [];
  const opened: { channelID: string; counter: number; head: RequestHead }[] = [];
  const channels = new Map<string, ChannelKeys>();
  const handshakes: HandshakeScript[] = [];
  const tunnels: TunnelScript[] = [];

  const handshakeAnswer = async (body: Bytes, signal: AbortSignal): Promise<Response> => {
    const request = JSON.parse(fromUTF8(body) ?? "") as { nonce: string; client_key: string };
    const nonce = fromB64u(request.nonce) ?? new Uint8Array(0);
    const clientKey = fromB64u(request.client_key) ?? new Uint8Array(0);
    const answer = async (quote: QuoteOptions = {}) => {
      const pair = await generateChannelKeyPair();
      const channelID = randomBytes(16);
      const peer = await importPeerKey(clientKey);
      if (!peer) {
        throw new Error("the client key does not import");
      }
      channels.set(toB64u(channelID), await deriveChannelKeys(pair.privateKey, peer, { nonce, channelID, clientKey, enclaveKey: pair.publicKey }, "enclave"));
      const data = concatBytes(quote.keyHash ?? (await keyHash(pair.publicKey)), quote.nonce ?? nonce);
      const answered = { v: 1, channel_id: toB64u(channelID), enclave_key: toB64u(pair.publicKey) };
      if (options.attest) {
        return { ...answered, ...(await options.attest(data)) };
      }
      return { ...answered, quote: toBase64(tdxQuote(data, quote.length)), event_log: toBase64(utf8("[]")), info: { compose_hash: "c0ffee", app_compose: "{}" } };
    };
    return (handshakes.shift() ?? honestHandshake)({ nonce, clientKey, signal, answer });
  };

  const tunnelAnswer = async (channelID: string, frame: Bytes, signal: AbortSignal): Promise<Response> => {
    const keys = channels.get(channelID);
    if (!keys) {
      return channelError("unknown_channel");
    }
    const request = await openRequest(keys.clientToEnclave, frame);
    if (!request) {
      return channelError("bad_frame");
    }
    const head = request.head as RequestHead;
    opened.push({ channelID, counter: request.counter, head });
    return (tunnels.shift() ?? echo)({
      channelID,
      counter: request.counter,
      head,
      body: request.body,
      signal,
      frames: (inner, chunkSize) => framesOf(keys, request.counter, inner, chunkSize),
      event: (seq, payload) => sealResponseFrame(keys.enclaveToClient, request.counter, seq, payload),
      sealed: async (seq, plaintext) => `data: ${toB64u(await seal(keys.enclaveToClient, request.counter, seq, plaintext))}\n\n`,
    });
  };

  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const body = bytesOf(init?.body);
    requests.push({ path: url.pathname, url: url.href, method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), credentials: init?.credentials, referrerPolicy: init?.referrerPolicy, redirect: init?.redirect, cache: init?.cache, body });
    const signal = init?.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    if (url.pathname === "/v1/handshake") {
      return rejectOnAbort(handshakeAnswer(body, signal), signal);
    }
    return rejectOnAbort(tunnelAnswer(url.pathname.slice("/v1/c/".length), body, signal), signal);
  };

  return {
    fetch,
    requests,
    opened,
    channels,
    handshakes,
    tunnels,
    handshakeCount: () => requests.filter((request) => request.path === "/v1/handshake").length,
    tunnelRequests: () => requests.filter((request) => request.path.startsWith("/v1/c/")),
    counters: () => requests.filter((request) => request.path.startsWith("/v1/c/")).map((request) => readU32(request.body, 0)),
  };
}

export type FakeEnclave = ReturnType<typeof fakeEnclave>;
