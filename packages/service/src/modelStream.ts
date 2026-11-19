import { readSSE } from "@wisp-embed/protocol/sse";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import { z } from "zod";
import type { Outcome } from "./log.js";
import { ProxyAuthRefusedError } from "./proxyAuth.js";

export interface ModelSettings {
  proxyURL: string;
  model: string;
  stallTimeoutMs: number;
  bearer: () => Promise<string>;
}

export interface ModelMessage {
  role: "system" | "user";
  content: string;
}

export class TurnFailure extends Error {
  constructor(
    readonly reason: TurnFailureReason,
    readonly outcome: Outcome,
  ) {
    super(outcome);
  }
}

const metadataSchema = z.looseObject({ resolved_model: z.string() });

const chunkSchema = z.looseObject({
  error: z.never().optional(),
  choices: z
    .array(z.looseObject({ delta: z.looseObject({ content: z.string().nullish() }).nullish(), finish_reason: z.string().nullish() }))
    .nullish(),
});

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").startsWith("text/event-stream");
}

function untilAborted(signal: AbortSignal): Promise<never> {
  const aborted = new Promise<never>((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("aborted"));
    }
    signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  aborted.catch(() => undefined);
  return aborted;
}

async function openStream(settings: ModelSettings, messages: ModelMessage[], signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  let authorization: string;
  try {
    authorization = await Promise.race([settings.bearer(), untilAborted(signal)]);
  } catch (error) {
    if (error instanceof ProxyAuthRefusedError) {
      throw new TurnFailure("modelUnavailable", "proxyAuthRefused");
    }
    throw new TurnFailure("modelUnavailable", "proxyAuthFailed");
  }
  let response: Response;
  try {
    response = await fetch(`${settings.proxyURL}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream", "x-wisp-proxy-auth": authorization },
      body: JSON.stringify({ model: settings.model, messages, temperature: 0, stream: true, stream_options: { include_usage: true } }),
      redirect: "error",
      signal,
    });
  } catch {
    throw new TurnFailure("modelUnavailable", "proxyUnreachable");
  }
  if (!response.ok || !response.body || !isEventStream(response)) {
    await response.body?.cancel().catch(() => undefined);
    throw new TurnFailure("modelUnavailable", "proxyRejected");
  }
  return response.body;
}

/*
 * Streams the text of one model call through wisp-proxy. The first event must
 * be the proxy's metadata naming the configured model; a reply counts only
 * with a finish reason and [DONE], after which the stream is read to its end
 * so the proxy does not see a disconnect; a break or stall after both no
 * longer fails the reply. Every failure before then, including a stall longer
 * than stallTimeoutMs, becomes a TurnFailure with a fixed outcome.
 */
export async function* streamModel(settings: ModelSettings, messages: ModelMessage[], signal: AbortSignal): AsyncGenerator<string> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const restartStallTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, settings.stallTimeoutMs);
  };
  const attributeFailure = (fallback: TurnFailure) => {
    if (signal.aborted) {
      return new TurnFailure("modelFailed", "clientDisconnected");
    }
    if (stalled) {
      return new TurnFailure("modelFailed", "stalled");
    }
    return fallback;
  };
  try {
    restartStallTimer();
    let body: ReadableStream<Uint8Array>;
    try {
      body = await openStream(settings, messages, controller.signal);
    } catch (error) {
      throw attributeFailure(error as TurnFailure);
    }
    let metadataSeen = false;
    let finishReasonSeen = false;
    let doneSeen = false;
    try {
      for await (const event of readSSE(body)) {
        restartStallTimer();
        if (!metadataSeen) {
          const metadata = metadataSchema.safeParse(parseJSON(event.data));
          if (event.event !== "metadata" || !metadata.success) {
            throw new TurnFailure("modelFailed", "metadataInvalid");
          }
          if (metadata.data.resolved_model !== settings.model) {
            throw new TurnFailure("modelMismatch", "modelMismatch");
          }
          metadataSeen = true;
          continue;
        }
        if (doneSeen) {
          continue;
        }
        if (event.data === "[DONE]") {
          doneSeen = true;
          continue;
        }
        const chunk = chunkSchema.safeParse(parseJSON(event.data));
        if (event.event !== "message" || !chunk.success) {
          throw new TurnFailure("modelFailed", "streamMalformed");
        }
        const choice = chunk.data.choices?.[0];
        if (choice?.delta?.content) {
          clearTimeout(timer);
          yield choice.delta.content;
          restartStallTimer();
        }
        if (choice?.finish_reason) {
          finishReasonSeen = true;
        }
      }
    } catch (error) {
      if (error instanceof TurnFailure) {
        throw error;
      }
      if (finishReasonSeen && doneSeen) {
        return;
      }
      throw attributeFailure(new TurnFailure("modelFailed", "streamBroken"));
    }
    if (!metadataSeen) {
      throw new TurnFailure("modelFailed", "metadataInvalid");
    }
    if (!finishReasonSeen || !doneSeen) {
      throw attributeFailure(new TurnFailure("modelFailed", "streamIncomplete"));
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
