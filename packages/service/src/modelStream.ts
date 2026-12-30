import { createHmac } from "node:crypto";
import { readSSE } from "@usewisp/embed-protocol/sse";
import { legacyCallsPerRound } from "@usewisp/embed-protocol/turn";
import type { ToolCall } from "@usewisp/embed-protocol/turn";
import { z } from "zod";
import { billingRefusalOf } from "./billingRefusal.js";
import type { CatalogueModel } from "./catalogue.js";
import { isContextOverflow } from "./contextOverflow.js";
import { requestBody } from "./modelRequest.js";
import type { ModelRequest } from "./modelRequest.js";
import { organizationHeader, proxyFetch } from "./proxyFetch.js";
import type { ProxyEndpoint } from "./proxyFetch.js";
import { createCallDrafts, toolCallDeltaSchema } from "./toolCalls.js";
import { TurnFailure } from "./turnFailure.js";
import { reportedUsage } from "./usageMeter.js";
import type { UsageMeter } from "./usageMeter.js";

export interface ProxySettings extends ProxyEndpoint {
  stallTimeoutMs: number;
  authorization: string;
  cacheKeySecret: Buffer;
}

export interface ModelCall {
  proxy: ProxySettings;
  model: CatalogueModel;
  assistantID: string;
  clerkOrganizationID: string | undefined;
  onOpened?: () => void;
}

export const cacheKeyPurpose = "wisp-embed/proxy-cache-key/v1";

const maxAnswerBytes = 1024 * 1024;
const lengthUsageWaitMs = 5_000;

const metadataSchema = z.looseObject({ resolved_provider: z.string(), resolved_model: z.string() });

const deltaSchema = z.looseObject({ content: z.string().nullish(), tool_calls: z.array(toolCallDeltaSchema).nullish() });

const chunkSchema = z.looseObject({
  error: z.never().optional(),
  usage: z.unknown().optional(),
  choices: z
    .array(
      z.looseObject({
        delta: deltaSchema.nullish(),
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

function reasoningBytes(delta: z.infer<typeof deltaSchema> | null | undefined): number {
  const sizes = [delta?.reasoning_content, delta?.reasoning].map((value) => {
    if (typeof value === "string") {
      return Buffer.byteLength(value, "utf8");
    }
    return 0;
  });
  return Math.max(...sizes);
}

function carriesOutput(delta: z.infer<typeof deltaSchema> | null | undefined): boolean {
  if (!delta) {
    return false;
  }
  return Boolean(delta.content) || (delta.tool_calls?.length ?? 0) > 0 || reasoningBytes(delta) > 0;
}

function isEventStream(response: Response): boolean {
  return (response.headers.get("content-type") ?? "").startsWith("text/event-stream");
}

interface OpenedStream {
  body: ReadableStream<Uint8Array>;
  providerID: string;
}

/*
 * Opens the proxy stream on the first provider of the model that answers, in
 * wisp-proxy's order, pinning each pair as "<provider>:fixed:<model>" so the
 * proxy never routes the prompt to a pair it did not list for the model. Only a failure before the
 * stream starts (unreachable proxy or a 5xx) moves on to the next provider;
 * a 402 (a quota refusal, carrying the Organization's limit when billing
 * refused it), a 429 or a closed attestation gate before any
 * POST, the fallback's included, stops at once; each attempt starts a fresh
 * stall window through onAttempt. A 400 whose
 * body is the provider's context-length refusal, as wisp-proxy recognizes it,
 * fails as contextTooLong so the caller can send a shorter history. Each
 * POST carries the Assistant's cache key, an HMAC of its ID, so the proxy
 * keeps the provider's prompt cache apart per Assistant, and names the
 * Organization by its Clerk organization ID when it has one.
 */
async function openStream(call: ModelCall, request: ModelRequest, signal: AbortSignal, onAttempt: () => void): Promise<OpenedStream> {
  const cacheKey = createHmac("sha256", call.proxy.cacheKeySecret).update(call.assistantID).digest("hex");
  const unreachable = new TurnFailure("modelUnavailable", "proxyUnreachable");
  const rejected = new TurnFailure("modelUnavailable", "proxyRejected");
  const unavailable = new TurnFailure("modelUnavailable", "proxyUnavailable");
  let failure = unavailable;
  for (const { providerID } of call.model.providers) {
    onAttempt();
    const sending = proxyFetch(call.proxy, "/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
        "x-wisp-proxy-auth": call.proxy.authorization,
        "x-wisp-cache-key": cacheKey,
        ...organizationHeader(call.clerkOrganizationID),
      },
      body: requestBody(`${providerID}:fixed:${call.model.modelID}`, request),
      redirect: "manual",
      signal,
    });
    let response: Response;
    try {
      response = await sending;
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
    if (response.status === 402) {
      throw new TurnFailure("modelUnavailable", "proxyQuota", await billingRefusalOf(response));
    }
    await response.body?.cancel().catch(() => undefined);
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
 * Client Tool calls it ends on, calling onOpened once the proxy accepted the
 * call. The first event must be the proxy's metadata
 * naming the pinned provider and model; a reply counts only with a finish
 * reason and [DONE], after which the stream is read to its end so the proxy
 * does not see a disconnect; a break or stall after both no longer fails the
 * reply. Calls count only with the finish reason tool_calls or stop, and only
 * when tools were offered; a reply without calls needs stop. A reply that
 * stops on length fails outputTokenLimit whatever follows, but only once the
 * usage or [DONE] arrives, at most 5 s after the finish, so the usage chunk
 * sent after the finish is metered and nothing after the finish counts as
 * text or calls. Only usage on the finish chunk or after it counts for such a
 * reply; an earlier report is partial. Text and calls together stay within 1 MB, and the provider must report its usage. Every
 * failure before then, including a stall longer than stallTimeoutMs, becomes
 * a TurnFailure with a fixed outcome. The meter records, whatever happens,
 * whether the call started streaming for the pinned pair, its output size,
 * its reasoning size, which the 1 MB does not cover, its output budget, which
 * caps the reasoning in an estimate, and its usage.
 */
export async function* streamModel(call: ModelCall, request: ModelRequest, signal: AbortSignal, meter: UsageMeter): AsyncGenerator<string, ToolCall[]> {
  meter.outputBudget = request.maxOutputTokens;
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  if (signal.aborted) {
    controller.abort();
  }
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
    const onAttempt = () => {
      meter.requestedAt = performance.now();
      restartStallTimer();
    };
    try {
      opened = await openStream(call, request, controller.signal, onAttempt);
    } catch (error) {
      throw attributeFailure(error as TurnFailure);
    }
    call.onOpened?.();
    let metadataSeen = false;
    let finishReason: string | undefined;
    let lengthSeen = false;
    let doneSeen = false;
    let answerBytes = 0;
    let textBytes = 0;
    const drafts = createCallDrafts(request.callsPerRound ?? legacyCallsPerRound);
    try {
      for await (const event of readSSE(opened.body)) {
        if (!lengthSeen) {
          restartStallTimer();
        }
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
          meter.providerID = opened.providerID;
          continue;
        }
        if (doneSeen) {
          continue;
        }
        if (event.data === "[DONE]") {
          doneSeen = true;
          if (lengthSeen) {
            break;
          }
          continue;
        }
        const chunk = chunkSchema.safeParse(parseJSON(event.data));
        if (event.event !== "message" || !chunk.success) {
          throw new TurnFailure("modelFailed", "streamMalformed");
        }
        meter.reported = reportedUsage(chunk.data.usage) ?? meter.reported;
        if (lengthSeen && meter.reported) {
          break;
        }
        if (lengthSeen) {
          continue;
        }
        const choice = chunk.data.choices?.[0];
        const text = choice?.delta?.content ?? "";
        if (carriesOutput(choice?.delta)) {
          meter.lastTokenAt = performance.now();
          meter.firstTokenAt ??= meter.lastTokenAt;
        }
        meter.reasoningBytes += reasoningBytes(choice?.delta);
        textBytes += Buffer.byteLength(text, "utf8");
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
          if (choice.finish_reason === "length") {
            lengthSeen = true;
            clearTimeout(timer);
            timer = setTimeout(() => controller.abort(), Math.min(call.proxy.stallTimeoutMs, lengthUsageWaitMs));
            meter.minimumOutputTokens = request.maxOutputTokens;
            meter.reported = reportedUsage(chunk.data.usage);
            if (meter.reported) {
              break;
            }
            continue;
          }
          if (choice.finish_reason !== "stop" && choice.finish_reason !== "tool_calls") {
            throw new TurnFailure("modelFailed", "finishInvalid");
          }
          finishReason = choice.finish_reason;
        }
      }
    } catch (error) {
      if (lengthSeen) {
        throw new TurnFailure("modelFailed", "outputTokenLimit");
      }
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
    if (lengthSeen) {
      throw new TurnFailure("modelFailed", "outputTokenLimit");
    }
    if (!finishReason || !doneSeen) {
      throw attributeFailure(new TurnFailure("modelFailed", "streamIncomplete"));
    }
    if (drafts.count() === 0 && finishReason !== "stop") {
      throw new TurnFailure("modelFailed", "streamIncomplete");
    }
    if (drafts.count() > 0 && request.tools.length === 0) {
      throw new TurnFailure("modelFailed", "toolCallsInvalid");
    }
    if (drafts.count() > 0 && request.toolsDisabled) {
      throw new TurnFailure("modelFailed", "tooManyToolCalls");
    }
    if (!meter.reported) {
      throw new TurnFailure("modelFailed", "usageMissing");
    }
    const calls = drafts.finish(new Map(request.tools.map((tool) => [tool.name, tool])));
    if (calls.reduce((total, call) => total + Buffer.byteLength(call.callID + call.name + JSON.stringify(call.arguments), "utf8"), textBytes) > maxAnswerBytes) {
      throw new TurnFailure("modelFailed", "answerTooLong");
    }
    return calls;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    controller.abort();
  }
}
