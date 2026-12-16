import { fromB64u, fromUTF8, randomBytes, toB64u, toBase64, utf8 } from "@usewisp/embed-protocol/channelBytes";
import type { Bytes } from "@usewisp/embed-protocol/channelBytes";
import { encodeResponsePayload, openRequest, sealResponseFrame } from "@usewisp/embed-protocol/channelFrames";
import type { RequestHead } from "@usewisp/embed-protocol/channelFrames";
import { deriveChannelKeys, generateChannelKeyPair, importPeerKey, keyHash } from "@usewisp/embed-protocol/channelKeys";
import type { ChannelKeys } from "@usewisp/embed-protocol/channelKeys";
import { reportData } from "@usewisp/embed-protocol/tdxReportData";
import { tdxQuote } from "./fakeEnclave.js";

const sse = { headers: { "content-type": "text/event-stream" } };

const outerAnswers = new WeakSet<Response>();

export function outer(response: Response): Response {
  outerAnswers.add(response);
  return response;
}

async function bodyBytes(body: BodyInit | null | undefined): Promise<Bytes> {
  return new Uint8Array(await new Response(body).arrayBuffer());
}

async function handshake(channels: Map<string, ChannelKeys>, body: Bytes): Promise<Response> {
  const request = JSON.parse(fromUTF8(body) ?? "") as { nonce: string; client_key: string };
  const nonce = fromB64u(request.nonce) ?? new Uint8Array(0);
  const clientKey = fromB64u(request.client_key) ?? new Uint8Array(0);
  const peer = await importPeerKey(clientKey);
  const pair = await generateChannelKeyPair();
  const channelID = randomBytes(16);
  if (!peer) {
    return Response.json({ error: "bad_handshake" }, { status: 400 });
  }
  channels.set(toB64u(channelID), await deriveChannelKeys(pair.privateKey, peer, { nonce, channelID, clientKey, enclaveKey: pair.publicKey }, "enclave"));
  const quote = toBase64(tdxQuote(reportData(await keyHash(pair.publicKey), nonce)));
  return Response.json({ v: 1, channel_id: toB64u(channelID), enclave_key: toB64u(pair.publicKey), quote, event_log: toBase64(utf8("[]")), info: { compose_hash: "c0ffee", app_compose: "{}" } });
}

/*
 * Streams an inner response as sealed frames as its body arrives: frame 0
 * carries the head, each chunk one more frame, and the end of the body the
 * FIN frame. A body that fails ends the stream without FIN, which the client
 * reads as a broken stream.
 */
function sealedStream(keys: ChannelKeys, counter: number, inner: Response): ReadableStream<Uint8Array> {
  const reader = inner.body?.getReader();
  let seq = 0;
  const frame = async (fin: boolean, body: Uint8Array) => {
    let head: { status: number; headers: Record<string, string> } | undefined;
    if (seq === 0) {
      head = { status: inner.status, headers: Object.fromEntries(inner.headers) };
    }
    const line = await sealResponseFrame(keys.enclaveToClient, counter, seq, encodeResponsePayload(fin, head, body));
    seq += 1;
    return utf8(line);
  };
  return new ReadableStream({
    pull: async (controller) => {
      try {
        const next = await reader?.read();
        if (!next || next.done) {
          controller.enqueue(await frame(true, new Uint8Array(0)));
          controller.close();
          return;
        }
        controller.enqueue(await frame(false, next.value));
      } catch {
        controller.close();
      }
    },
    cancel: async () => {
      await reader?.cancel().catch(() => undefined);
    },
  });
}

/*
 * A fetch that plays the Embed service's channel around an inner fetch: it
 * answers handshakes with a TDX-layout quote, opens each tunnel frame,
 * passes the inner request (URL rebuilt on the base, sealed headers, body as
 * text) with the outer signal to the inner fetch, and seals what that answers.
 * An inner fetch that rejects rejects the outer one, and an answer marked
 * outer is the channel's own answer to the frame, sent unsealed.
 */
export function sealedFetch(inner: typeof fetch, base = "https://embed.example"): typeof fetch {
  const channels = new Map<string, ChannelKeys>();
  return async (input, init) => {
    const url = new URL(String(input));
    const body = await bodyBytes(init?.body);
    init?.signal?.throwIfAborted();
    if (url.pathname === "/v1/handshake") {
      return handshake(channels, body);
    }
    const keys = channels.get(url.pathname.slice("/v1/c/".length));
    const opened = keys && (await openRequest(keys.clientToEnclave, body));
    if (!keys || !opened) {
      return Response.json({ error: "bad_frame" }, { status: 400 });
    }
    const head = opened.head as RequestHead;
    let innerBody: string | Uint8Array<ArrayBuffer> | undefined;
    if (opened.body.length > 0) {
      innerBody = fromUTF8(opened.body);
    }
    const contentType = head.headers["content-type"] ?? "";
    if (contentType.startsWith("audio/") || contentType === "application/octet-stream") {
      innerBody = new Uint8Array(opened.body);
    }
    const answer = await inner(`${base}${head.path}`, { method: head.method, headers: head.headers, body: innerBody, signal: init?.signal });
    if (outerAnswers.has(answer)) {
      return answer;
    }
    return new Response(sealedStream(keys, opened.counter, answer), sse);
  };
}
