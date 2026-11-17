import { readSSE } from "@wisp-embed/protocol/sse";
import type { TurnFailureReason } from "@wisp-embed/protocol/turn";
import { z } from "zod";
import type { CatalogueModel } from "./catalogue.js";
import type { Outcome } from "./log.js";
import { ProxyAuthRefusedError } from "./proxyAuth.js";

export interface ProxySettings {
  proxyURL: string;
  stallTimeoutMs: number;
  bearer: () => Promise<string>;
}

export interface ModelCall {
  proxy: ProxySettings;
  model: CatalogueModel;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant";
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

const metadataSchema = z.looseObject({ resolved_provider: z.string(), resolved_model: z.string() });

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

interface OpenedStream {
  body: ReadableStream<Uint8Array>;
  providerID: string;
}

/*
 * Opens the proxy stream on the first evaluated provider of the model that
 * answers, pinning each pair as "<provider>:fixed:<model>" so the proxy never
 * routes the prompt to a pair Wisp did not evaluate. Only a failure before the
 * stream starts (unreachable proxy or a 5xx) moves on to the next provider;
 * each attempt starts a fresh stall window through onAttempt.
 */
async function openStream(call: ModelCall, messages: ModelMessage[], signal: AbortSignal, onAttempt: () => void): Promise<OpenedStream> {
  let authorization: string;
  try {
    authorization = await Promise.race([call.proxy.bearer(), untilAborted(signal)]);
  } catch (error) {
    if (error instanceof ProxyAuthRefusedError) {
      throw new TurnFailure("modelUnavailable", "proxyAuthRefused");
    }
    throw new TurnFailure("modelUnavailable", "proxyAuthFailed");
  }
  const unreachable = new TurnFailure("modelUnavailable", "proxyUnreachable");
  const rejected = new TurnFailure("modelUnavailable", "proxyRejected");
  let failure = rejected;
  for (const { providerID } of call.model.providers) {
    onAttempt();
    let response: Response;
    try {
      response = await fetch(`${call.proxy.proxyURL}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", "x-wisp-proxy-auth": authorization },
        body: JSON.stringify({ model: `${providerID}:fixed:${call.model.modelID}`, messages, temperature: 0, stream: true, stream_options: { include_usage: true } }),
        redirect: "manual",
        signal,
      });
    } catch {
      failure = unreachable;
      if (signal.aborted) {
        throw failure;
      }
      continue;
    }
    if (response.ok && response.body && isEventStream(response)) {
      return { body: response.body, providerID };
    }
    await response.body?.cancel().catch(() => undefined);
    failure = rejected;
    if (response.status < 500) {
      throw failure;
    }
  }
  throw failure;
}

/*
 * Streams the text of one model call through wisp-proxy. The first event must
 * be the proxy's metadata naming the pinned provider and model; a reply counts only
 * with a finish reason and [DONE], after which the stream is read to its end
 * so the proxy does not see a disconnect; a break or stall after both no
 * longer fails the reply. Every failure before then, including a stall longer
 * than stallTimeoutMs, becomes a TurnFailure with a fixed outcome.
 */
export async function* streamModel(call: ModelCall, messages: ModelMessage[], signal: AbortSignal): AsyncGenerator<string> {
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
    }, call.proxy.stallTimeoutMs);
  };
  const attributeFailure = (fallback: TurnFailure) => {
    if (signal.aborted) {
      return new TurnFailure("modelFailed", "turnTimedOut");
    }
    if (stalled) {
      return new TurnFailure("modelFailed", "stalled");
    }
    return fallback;
  };
  try {
    restartStallTimer();
    let opened: OpenedStream;
    try {
      opened = await openStream(call, messages, controller.signal, restartStallTimer);
    } catch (error) {
      throw attributeFailure(error as TurnFailure);
    }
    let metadataSeen = false;
    let finishReasonSeen = false;
    let doneSeen = false;
    try {
      for await (const event of readSSE(opened.body)) {
        restartStallTimer();
        if (!metadataSeen) {
          const metadata = metadataSchema.safeParse(parseJSON(event.data));
          if (event.event !== "metadata" || !metadata.success) {
            throw new TurnFailure("modelFailed", "metadataInvalid");
          }
          if (metadata.data.resolved_model !== call.model.modelID || metadata.data.resolved_provider !== opened.providerID) {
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
          if (choice.finish_reason !== "stop") {
            throw new TurnFailure("modelFailed", "streamIncomplete");
          }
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
