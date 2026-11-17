import { tokenExpired } from "@wisp-embed/protocol/sessionToken";
import { readSSE } from "@wisp-embed/protocol/sse";
import { knownKinds, sequencedEventSchema, turnEventSchema, turnPath } from "@wisp-embed/protocol/turn";
import type { TurnEvent, TurnFailureReason } from "@wisp-embed/protocol/turn";
import { createTokenKeeper } from "./sessionTokens.js";
import type { GetSessionToken } from "./sessionTokens.js";

export type LocalFailureReason = "requestRejected" | "connectionLost" | "protocolError" | "unauthenticated";

export type TurnOutcome =
  | { status: "completed" }
  | { status: "failed"; reason: TurnFailureReason | LocalFailureReason; httpStatus?: number };

export interface ConversationOptions {
  serviceURL: string;
  assistantID: string;
  getSessionToken: GetSessionToken;
  fetch?: typeof fetch;
}

export interface SendOptions {
  onEvent?: (event: TurnEvent) => void;
  signal?: AbortSignal;
}

export interface Conversation {
  sendMessage: (text: string, options?: SendOptions) => Promise<TurnOutcome>;
  close: () => void;
}

const connectionLost: TurnOutcome = { status: "failed", reason: "connectionLost" };
const unauthenticated: TurnOutcome = { status: "failed", reason: "unauthenticated" };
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

async function isTokenExpired(response: Response): Promise<boolean> {
  const body = parseJSON(await response.text().catch(() => ""));
  return typeof body === "object" && body !== null && "error" in body && body.error === tokenExpired;
}

export function createConversation(options: ConversationOptions): Conversation {
  const url = `${options.serviceURL.replace(/\/$/, "")}${turnPath(options.assistantID)}`;
  const fetcher = options.fetch ?? globalThis.fetch;
  const keeper = createTokenKeeper(options.getSessionToken);
  const post = async (token: string, text: string, signal: AbortSignal | undefined): Promise<Response | undefined> => {
    try {
      return await fetcher(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({ message: { text } }),
        credentials: "omit",
        signal,
      });
    } catch {
      return undefined;
    }
  };
  return {
    async sendMessage(text, sendOptions = {}) {
      let token = await keeper.usable();
      if (!token) {
        return unauthenticated;
      }
      let response = await post(token, text, sendOptions.signal);
      if (response?.status === 401 && (await isTokenExpired(response))) {
        token = await keeper.afterExpired(token);
        if (!token) {
          return unauthenticated;
        }
        response = await post(token, text, sendOptions.signal);
      }
      if (!response) {
        return connectionLost;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        if (response.status === 401) {
          return { ...unauthenticated, httpStatus: 401 };
        }
        return { status: "failed", reason: "requestRejected", httpStatus: response.status };
      }
      return readTurn(response.body, sendOptions.onEvent);
    },
    close: () => keeper.close(),
  };
}
