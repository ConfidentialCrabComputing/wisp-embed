import { fromB64u, randomBytes, toB64u } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey } from "@usewisp/embed-protocol/channelKeys";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { encodeRequestPayload, openResponseFrame, sealRequest } from "@usewisp/embed-protocol/channelFrames";
import type { RequestHead, ResponseHead } from "@usewisp/embed-protocol/channelFrames";
import type { Attestation, QuoteSource } from "../../src/quoteSource.js";

export const fakeQuoteLength = 1020;

const fakeReportDataOffset = 568;

export interface FakeQuotes extends QuoteSource {
  requested: Bytes[];
  failing: boolean;
  hold: (until: Promise<void>) => void;
}

export function fakeQuoteSource(): FakeQuotes {
  let gate: Promise<void> = Promise.resolve();
  const quotes: FakeQuotes = {
    requested: [],
    failing: false,
    hold: (until) => {
      gate = until;
    },
    quote: async (reportData): Promise<Attestation> => {
      quotes.requested.push(reportData);
      await gate;
      if (quotes.failing) {
        throw new Error("The quote could not be made");
      }
      const quote = new Uint8Array(fakeQuoteLength);
      quote.set([4, 0, 2, 0, 0x81, 0, 0, 0]);
      quote.set(reportData, fakeReportDataOffset);
      return {
        quote: Buffer.from(quote).toString("base64"),
        eventLog: Buffer.from("[]", "utf8").toString("base64"),
        info: { composeHash: "ab".repeat(32), appCompose: '{"services":{}}' },
      };
    },
  };
  return quotes;
}

export interface HandshakeAnswer {
  v: number;
  channel_id: string;
  enclave_key: string;
  quote: string;
  event_log: string;
  info: { compose_hash: string; app_compose: string };
}

export interface TestChannel {
  url: string;
  channelID: string;
  keys: ChannelKeys;
  nonce: Bytes;
  enclaveKey: Bytes;
  answer: HandshakeAnswer;
}

export function postHandshake(url: string, body: string): Promise<Response> {
  return fetch(`${url}/v1/handshake`, { method: "POST", headers: { "content-type": "application/json" }, body });
}

export async function openChannel(url: string): Promise<TestChannel> {
  const pair = await generateChannelKeyPair();
  const nonce = randomBytes(32);
  const response = await postHandshake(url, JSON.stringify({ v: 1, nonce: toB64u(nonce), client_key: toB64u(pair.publicKey) }));
  if (response.status !== 200) {
    throw new Error(`The handshake answered ${response.status}`);
  }
  const answer = (await response.json()) as HandshakeAnswer;
  const enclaveKey = fromB64u(answer.enclave_key) ?? new Uint8Array(0);
  const peer = await importPeerKey(enclaveKey);
  if (!peer) {
    throw new Error("The enclave key does not import");
  }
  const context = { nonce, channelID: fromB64u(answer.channel_id) ?? new Uint8Array(0), clientKey: pair.publicKey, enclaveKey };
  const keys = await deriveChannelKeys(pair.privateKey, peer, context, "client");
  return { url, channelID: answer.channel_id, keys, nonce, enclaveKey, answer };
}

export function sealFrame(channel: TestChannel, counter: number, head: RequestHead, body: Uint8Array = new Uint8Array(0)): Promise<Bytes> {
  return sealRequest(channel.keys.clientToEnclave, counter, encodeRequestPayload(head, body));
}

export interface PostOptions {
  origin?: string;
  signal?: AbortSignal;
  url?: string;
}

export function postFrame(channel: TestChannel, frame: Bytes, options: PostOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/octet-stream" };
  if (options.origin !== undefined) {
    headers.origin = options.origin;
  }
  return fetch(`${options.url ?? channel.url}/v1/c/${channel.channelID}`, { method: "POST", headers, body: frame, signal: options.signal });
}

export type SseItem = { kind: "comment"; at: number } | { kind: "data"; value: string; at: number };

export async function* sseItems(response: Response): AsyncGenerator<SseItem> {
  if (!response.body) {
    return;
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    text += value;
    const lines = text.split("\n");
    text = lines.pop() ?? "";
    for (const line of lines.filter((candidate) => candidate !== "")) {
      if (line.startsWith(":")) {
        yield { kind: "comment", at: performance.now() };
      } else {
        yield { kind: "data", value: line.slice("data: ".length), at: performance.now() };
      }
    }
  }
}

export interface OpenedFrame {
  fin: boolean;
  body: Bytes;
  sealedLength: number;
  at: number;
}

export interface SealedReply {
  head: ResponseHead;
  body: Bytes;
  text: string;
  frames: OpenedFrame[];
  comments: number[];
  fin: boolean;
}

export async function readReply(channel: TestChannel, counter: number, response: Response): Promise<SealedReply> {
  const reply: SealedReply = { head: { status: 0, headers: {} }, body: new Uint8Array(0), text: "", frames: [], comments: [], fin: false };
  for await (const item of sseItems(response)) {
    if (item.kind === "comment") {
      reply.comments.push(item.at);
      continue;
    }
    const opened = await openResponseFrame(channel.keys.enclaveToClient, counter, reply.frames.length, item.value);
    if (!opened) {
      throw new Error(`Frame ${reply.frames.length} does not open`);
    }
    if (opened.head) {
      reply.head = opened.head as ResponseHead;
    }
    reply.frames.push({ fin: opened.fin, body: opened.body, sealedLength: (fromB64u(item.value) ?? new Uint8Array(0)).length, at: item.at });
    reply.fin = opened.fin;
  }
  reply.body = new Uint8Array(Buffer.concat(reply.frames.map((frame) => frame.body)));
  reply.text = Buffer.from(reply.body).toString("utf8");
  return reply;
}

export async function exchange(channel: TestChannel, counter: number, head: RequestHead, body?: Uint8Array, options?: PostOptions): Promise<SealedReply> {
  const response = await postFrame(channel, await sealFrame(channel, counter, head, body), options);
  if (response.status !== 200) {
    throw new Error(`The tunnel answered ${response.status} ${await response.text()}`);
  }
  return readReply(channel, counter, response);
}
