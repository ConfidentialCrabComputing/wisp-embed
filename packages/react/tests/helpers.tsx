import { StrictMode } from "react";
import type { ReactNode } from "react";
import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { sealedFetch } from "../../sdk/tests/helpers/sealedFetch.js";
import { ConversationProvider } from "../src/conversationProvider.js";
import type { ConversationCallbacks } from "../src/conversationTypes.js";

afterEach(() => {
  cleanup();
});

export interface InnerRequest {
  method: string;
  path: string;
  body: string;
}

export type Answer = (request: InnerRequest) => Response | Promise<Response>;

export interface FakeService {
  fetch: typeof fetch;
  requests: InnerRequest[];
  turns: Answer[];
  reads: Answer[];
  others: Answer[];
  messageIDs: string[];
  dictation: boolean;
  realtime?: Answer;
  capabilitiesHeld?: Promise<void>;
  capabilitiesFail?: boolean;
  messageBytes?: number;
  cancellation?: boolean;
  documents?: boolean;
}

export const capabilities = (dictation: boolean) => ({ maxMessageBytes: 16_384, images: { readable: true, mediaTypes: ["image/png"], maxImageBytes: 1_000_000, maxImagesPerMessage: 2 }, dictation });

function next(queue: Answer[], request: InnerRequest): Response | Promise<Response> {
  const answer = queue.shift();
  if (!answer) {
    throw new TypeError(`unexpected ${request.method} ${request.path}`);
  }
  return answer(request);
}

/*
 * A scripted service behind the real sealed channel: capability reads are
 * always answered, Turns, Conversation reads and every other request take
 * the next answer of their own queue, and every Turn's message id is kept.
 * With a realtime answer, the capabilities turn realtime on for French and
 * every realtime dictation request goes to that answer.
 */
export function fakeService(): FakeService {
  const service: FakeService = { fetch: fetch, requests: [], turns: [], reads: [], others: [], messageIDs: [], dictation: false };
  const inner = vi.fn<typeof fetch>(async (input, init) => {
    const request = { method: init?.method ?? "GET", path: new URL(String(input)).pathname, body: String(init?.body ?? "") };
    service.requests.push(request);
    if (request.path.endsWith("/capabilities")) {
      await service.capabilitiesHeld;
      if (service.capabilitiesFail) {
        return Response.json({ error: "internalError" }, { status: 500 });
      }
      if (service.realtime) {
        return Response.json({ ...capabilities(service.dictation), maxMessageBytes: service.messageBytes ?? 16_384, realtimeDictation: true, realtimeLanguages: ["fr"] });
      }
      if (service.documents) {
        return Response.json({ ...capabilities(service.dictation), documents: { mediaTypes: ["text/plain"], maxDocumentBytes: 1024, maxDocumentsPerMessage: 2 } });
      }
      return Response.json({ ...capabilities(service.dictation), cancellation: service.cancellation });
    }
    if (service.realtime && request.path.includes("/realtime-dictations/")) {
      return service.realtime(request);
    }
    if (request.method === "POST" && request.path.endsWith("/browser-session-tokens")) {
      return Response.json({ token: "wst_browser", expiresIn: 900 }, { status: 201 });
    }
    if (request.method === "POST" && request.path.endsWith("/turns")) {
      service.messageIDs.push((JSON.parse(request.body) as { messageID: string }).messageID);
      return next(service.turns, request);
    }
    if (request.method === "GET" && /\/conversations\/[^/]+$/.test(request.path)) {
      return next(service.reads, request);
    }
    return next(service.others, request);
  });
  service.fetch = sealedFetch(inner);
  return service;
}

export function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

export function heldStream(parts: string[], held: Promise<void>, holdAt = 1): Response {
  const encoder = new TextEncoder();
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index === holdAt) {
        await held;
      }
      const part = parts[index];
      index += 1;
      if (part === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(part));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

export function frames(events: Record<string, unknown>[]): string[] {
  return events.map((event, index) => `id: ${index + 1}\ndata: ${JSON.stringify({ seq: index + 1, ...event })}\n\n`);
}

export function providerFor(service: FakeService, options: ConversationCallbacks & { strict?: boolean } = {}) {
  const { strict, ...callbacks } = options;
  return function Wrapper({ children }: { children: ReactNode }) {
    const provider = (
      <ConversationProvider serviceURL="http://127.0.0.1:8787" assistantID="a" getSessionToken={async () => ({ token: "wst_test", expiresIn: 900 })} fetch={service.fetch} verification="off" {...callbacks}>
        {children}
      </ConversationProvider>
    );
    if (strict) {
      return <StrictMode>{provider}</StrictMode>;
    }
    return provider;
  };
}
