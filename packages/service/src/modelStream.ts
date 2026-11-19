import { readSSE } from "@wisp-embed/protocol/sse";
import type { ToolCall } from "@wisp-embed/protocol/turn";
import { z } from "zod";
import type { ClientTool } from "./assistantDocument.js";
import type { CatalogueModel } from "./catalogue.js";
import { isContextOverflow } from "./contextOverflow.js";
import { ProxyAuthRefusedError } from "./proxyAuth.js";
import { createCallDrafts, toolCallDeltaSchema } from "./toolCalls.js";
import { TurnFailure } from "./turnFailure.js";
import { reportedUsage } from "./usageMeter.js";
import type { UsageMeter } from "./usageMeter.js";

export interface ProxySettings {
  proxyURL: string;
  stallTimeoutMs: number;
  bearer: () => Promise<string>;
}

export interface ModelCall {
  proxy: ProxySettings;
  model: CatalogueModel;
}

interface WireToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export type UserContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ModelMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | UserContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: WireToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ModelRequest {
  messages: ModelMessage[];
  tools: ClientTool[];
  toolsDisabled: boolean;
  maxOutputTokens?: number;
}

const maxAnswerBytes = 1024 * 1024;

const metadataSchema = z.looseObject({ resolved_provider: z.string(), resolved_model: z.string() });

const chunkSchema = z.looseObject({
  error: z.never().optional(),
  usage: z.unknown().optional(),
  choices: z
    .array(
      z.looseObject({
        delta: z.looseObject({ content: z.string().nullish(), tool_calls: z.array(toolCallDeltaSchema).nullish() }).nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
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

export function wireTools(tools: ClientTool[]): object[] {
  return tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
}

function requestBody(call: ModelCall, providerID: string, request: ModelRequest): string {
  const body: Record<string, unknown> = { model: `${providerID}:fixed:${call.model.modelID}`, messages: request.messages, temperature: 0, stream: true, stream_options: { include_usage: true } };
  if (request.maxOutputTokens !== undefined) {
    body.max_tokens = request.maxOutputTokens;
  }
  if (request.tools.length > 0) {
    body.tools = wireTools(request.tools);
    if (request.toolsDisabled) {
      body.tool_choice = "none";
    }
  }
  return JSON.stringify(body);
}

/*
 * Opens the proxy stream on the first evaluated provider of the model that
 * answers, pinning each pair as "<provider>:fixed:<model>" so the proxy never
 * routes the prompt to a pair Wisp did not evaluate. Only a failure before the
 * stream starts (unreachable proxy or a 5xx) moves on to the next provider;
 * a 402 (the proxy's account has no allowance left) or a 429 stops at once;
 * each attempt starts a fresh stall window through onAttempt. A 400 whose
 * body is the provider's context-length refusal, as wisp-proxy recognizes it,
 * fails as contextTooLong so the caller can send a shorter history.
 */
async function openStream(call: ModelCall, request: ModelRequest, signal: AbortSignal, onAttempt: () => void): Promise<OpenedStream> {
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
  const unavailable = new TurnFailure("modelUnavailable", "proxyUnavailable");
  let failure = unavailable;
  for (const { providerID } of call.model.providers) {
    onAttempt();
    let response: Response;
    try {
      response = await fetch(`${call.proxy.proxyURL}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream", "x-wisp-proxy-auth": authorization },
        body: requestBody(call, providerID, request),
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
    if (await isContextOverflow(response)) {
      throw new TurnFailure("contextTooLong", "contextTooLong");
    }
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 402) {
      throw new TurnFailure("modelUnavailable", "proxyQuota");
    }
    if (response.status === 429) {
      throw new TurnFailure("modelUnavailable", "proxyRateLimited");
    }
    if (response.status < 500) {
      throw rejected;
    }
    failure = unavailable;
  }
  throw failure;
}

/*
 * Streams the text of one model call through wisp-proxy and returns the
 * Client Tool calls it ends on. The first event must be the proxy's metadata
 * naming the pinned provider and model; a reply counts only with a finish
 * reason and [DONE], after which the stream is read to its end so the proxy
 * does not see a disconnect; a break or stall after both no longer fails the
 * reply. Calls count only with the finish reason tool_calls or stop, and only
 * when tools were offered; a reply without calls needs stop. Text and calls
 * together stay within 1 MB, and the provider must report its usage. Every
 * failure before then, including a stall longer than stallTimeoutMs, becomes
 * a TurnFailure with a fixed outcome. The meter records, whatever happens,
 * whether the call started streaming for the pinned pair, its output size and
 * its usage.
 */
export async function* streamModel(call: ModelCall, request: ModelRequest, signal: AbortSignal, meter: UsageMeter): AsyncGenerator<string, ToolCall[]> {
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
      opened = await openStream(call, request, controller.signal, restartStallTimer);
    } catch (error) {
      throw attributeFailure(error as TurnFailure);
    }
    let metadataSeen = false;
    let finishReason: string | undefined;
    let doneSeen = false;
    let answerBytes = 0;
    const drafts = createCallDrafts();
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
          meter.started = true;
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
        meter.reported = reportedUsage(chunk.data.usage) ?? meter.reported;
        const choice = chunk.data.choices?.[0];
        const text = choice?.delta?.content ?? "";
        answerBytes += Buffer.byteLength(text, "utf8") + drafts.add(choice?.delta?.tool_calls ?? []);
        meter.outputBytes = answerBytes;
        if (answerBytes > maxAnswerBytes) {
          throw new TurnFailure("modelFailed", "answerTooLong");
        }
        if (text) {
          clearTimeout(timer);
          yield text;
          restartStallTimer();
        }
        if (choice?.finish_reason) {
          if (choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls") {
            throw new TurnFailure("modelFailed", "streamIncomplete");
          }
          finishReason = choice.finish_reason;
        }
      }
    } catch (error) {
      if (error instanceof TurnFailure) {
        throw error;
      }
      if (!finishReason || !doneSeen) {
        throw attributeFailure(new TurnFailure("modelFailed", "streamBroken"));
      }
    }
    if (!metadataSeen) {
      throw new TurnFailure("modelFailed", "metadataInvalid");
    }
    if (!finishReason || !doneSeen) {
      throw attributeFailure(new TurnFailure("modelFailed", "streamIncomplete"));
    }
    if (drafts.count() === 0 && finishReason !== "stop") {
      throw new TurnFailure("modelFailed", "streamIncomplete");
    }
    if (drafts.count() > 0 && (request.tools.length === 0 || request.toolsDisabled)) {
      throw new TurnFailure("modelFailed", "toolCallsInvalid");
    }
    if (!meter.reported) {
      throw new TurnFailure("modelFailed", "usageMissing");
    }
    return drafts.finish(new Map(request.tools.map((tool) => [tool.name, tool])));
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
