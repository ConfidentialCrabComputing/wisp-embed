import { readSSE } from "@wisp-embed/protocol/sse";
import { knownKinds, sequencedEventSchema, turnEventSchema, turnPath } from "@wisp-embed/protocol/turn";
import type { TurnEvent, TurnFailureReason } from "@wisp-embed/protocol/turn";

export type LocalFailureReason = "requestRejected" | "connectionLost" | "protocolError";

export type TurnOutcome =
  | { status: "completed" }
  | { status: "failed"; reason: TurnFailureReason | LocalFailureReason; httpStatus?: number };

export interface ConversationOptions {
  serviceURL: string;
  assistantID: string;
  fetch?: typeof fetch;
}

export interface SendOptions {
  onEvent?: (event: TurnEvent) => void;
  signal?: AbortSignal;
}

export interface Conversation {
  sendMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome>;
}

const connectionLost: TurnOutcome = { status: "failed", reason: "connectionLost" };
const protocolError: TurnOutcome = { status: "failed", reason: "protocolError" };

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/*
 * Reads one Turn's stream until its terminal event. Sequence numbers must
 * strictly increase and equal the SSE id; unknown kinds are skipped so a newer
 * service stays readable. A stream that ends or breaks before the terminal
 * event is a lost connection; errors thrown by onEvent reach the caller.
 */
async function readTurn(body: ReadableStream<Uint8Array>, onEvent: SendOptions["onEvent"]): Promise<TurnOutcome> {
  const frames = readSSE(body);
  let lastSeq = 0;
  try {
    for (;;) {
      let next: IteratorResult<{ data: string; eventID?: string }>;
      try {
        next = await frames.next();
      } catch {
        return connectionLost;
      }
      if (next.done) {
        return connectionLost;
      }
      const payload = parseJSON(next.value.data);
      const sequenced = sequencedEventSchema.safeParse(payload);
      if (!sequenced.success || sequenced.data.seq <= lastSeq || next.value.eventID !== String(sequenced.data.seq)) {
        return protocolError;
      }
      lastSeq = sequenced.data.seq;
      if (!knownKinds.includes(sequenced.data.kind)) {
        continue;
      }
      const event = turnEventSchema.safeParse(payload);
      if (!event.success) {
        return protocolError;
      }
      onEvent?.(event.data);
      if (event.data.kind === "turn.completed") {
        return { status: "completed" };
      }
      if (event.data.kind === "turn.failed") {
        return { status: "failed", reason: event.data.failure.reason };
      }
    }
  } finally {
    await frames.return(undefined);
  }
}

export function createConversation(options: ConversationOptions): Conversation {
  const url = `${options.serviceURL.replace(/\/$/, "")}${turnPath(options.assistantID)}`;
  const fetcher = options.fetch ?? globalThis.fetch;
  return {
    async sendMessage(text, sendOptions = {}) {
      let response: Response;
      try {
        response = await fetcher(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify({ message: { text } }),
          signal: sendOptions.signal,
        });
      } catch {
        return connectionLost;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return { status: "failed", reason: "requestRejected", httpStatus: response.status };
      }
      return readTurn(response.body, sendOptions.onEvent);
    },
  };
}
