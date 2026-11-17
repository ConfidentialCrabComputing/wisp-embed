import { z } from "zod";
import { InfraError, toolCallFrom } from "../types.js";
import type { ChatMessage, ModelClient, ModelReply, ModelRequest, StopReason, ToolCall, Usage } from "../types.js";
import { retryAfterFromHeaders } from "./retry.js";
import { readSSE } from "./sse.js";

export interface OpenAICompatibleOptions {
  baseURL: string;
  model: string;
  maxTokens: number;
  headers: Record<string, string>;
  freshHeaders?: () => Record<string, string>;
}

type WirePart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type WireToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type WireMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | WirePart[] }
  | { role: "assistant"; content: string | null; tool_calls?: WireToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const chunkSchema = z.object({
  model: z.string().nullish(),
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number(),
                  id: z.string().nullish(),
                  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
                }),
              )
              .nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: z
    .object({
      prompt_tokens: z.number(),
      completion_tokens: z.number(),
      prompt_tokens_details: z.object({ cached_tokens: z.number().nullish() }).nullish(),
    })
    .nullish(),
});

const metadataSchema = z.looseObject({ resolved_provider: z.string(), resolved_model: z.string() });

function toWireMessage(message: ChatMessage): WireMessage {
  if (message.role === "user") {
    if (message.images.length === 0) {
      return { role: "user", content: message.text };
    }
    const images: WirePart[] = message.images.map((image) => ({ type: "image_url", image_url: { url: `data:${image.mediaType};base64,${image.base64}` } }));
    return { role: "user", content: [...images, { type: "text", text: message.text }] };
  }
  if (message.role === "tool") {
    return { role: "tool", tool_call_id: message.callID, content: message.content };
  }
  const wire: WireMessage = { role: "assistant", content: message.text || null };
  if (message.toolCalls.length > 0) {
    wire.tool_calls = message.toolCalls.map((call) => ({
      id: call.callID,
      type: "function",
      function: { name: call.name, arguments: call.rawArguments ?? JSON.stringify(call.arguments) },
    }));
  }
  return wire;
}

function requestBody(request: ModelRequest, options: OpenAICompatibleOptions): Record<string, unknown> {
  return {
    model: options.model,
    max_tokens: options.maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    temperature: 0,
    messages: [{ role: "system", content: request.system }, ...request.messages.map(toWireMessage)],
    tools: request.tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })),
  };
}

function statusError(response: Response): InfraError {
  if (response.status === 429) {
    return new InfraError("rateLimited", "HTTP 429", retryAfterFromHeaders(response.headers));
  }
  if (response.status >= 500) {
    return new InfraError("server", `HTTP ${response.status}`);
  }
  return new InfraError("request", `HTTP ${response.status}`);
}

function stopReason(finishReason: string): StopReason {
  const reasons: Record<string, StopReason> = { stop: "end", tool_calls: "toolCalls", length: "truncated", content_filter: "refusal" };
  return reasons[finishReason] ?? "other";
}

interface PartialCall {
  callID: string;
  name: string;
  arguments: string;
}

function finishCall(partial: PartialCall): ToolCall {
  let parsed: unknown;
  try {
    parsed = JSON.parse(partial.arguments || "{}");
  } catch {
    parsed = undefined;
  }
  return toolCallFrom(partial.callID, partial.name, parsed, partial.arguments);
}

async function collect(body: AsyncIterable<Uint8Array>): Promise<ModelReply> {
  let text = "";
  let finishReason: string | undefined;
  let usage: Usage | undefined;
  let servedModel = "";
  let servedProvider: string | undefined;
  let metadataSeen = false;
  let chunkSeen = false;
  const calls = new Map<number, PartialCall>();
  for await (const event of readSSE(body)) {
    if (event.data === "[DONE]") {
      break;
    }
    let payload: unknown;
    try {
      payload = JSON.parse(event.data);
    } catch {
      throw new InfraError("malformedResponse", "A stream event was not JSON");
    }
    if (event.event === "metadata") {
      if (metadataSeen || chunkSeen) {
        throw new InfraError("malformedResponse", "The metadata event must come once, before any chunk");
      }
      metadataSeen = true;
      const metadata = metadataSchema.parse(payload);
      servedModel = metadata.resolved_model;
      servedProvider = metadata.resolved_provider;
      continue;
    }
    const chunk = chunkSchema.safeParse(payload);
    if (!chunk.success) {
      throw new InfraError("malformedResponse", "A stream chunk did not match the chat completions shape");
    }
    chunkSeen = true;
    if (chunk.data.model && servedProvider === undefined) {
      servedModel = chunk.data.model;
    }
    if (chunk.data.usage) {
      usage = {
        inputTokens: chunk.data.usage.prompt_tokens,
        outputTokens: chunk.data.usage.completion_tokens,
        cachedInputTokens: chunk.data.usage.prompt_tokens_details?.cached_tokens ?? 0,
      };
    }
    const choice = chunk.data.choices?.[0];
    if (!choice) {
      continue;
    }
    text += choice.delta?.content ?? "";
    for (const delta of choice.delta?.tool_calls ?? []) {
      const current = calls.get(delta.index) ?? { callID: "", name: "", arguments: "" };
      current.callID += delta.id ?? "";
      current.name += delta.function?.name ?? "";
      current.arguments += delta.function?.arguments ?? "";
      calls.set(delta.index, current);
    }
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
  }
  if (!finishReason) {
    throw new InfraError("malformedResponse", "The stream ended without a finish reason");
  }
  const toolCalls = [...calls.entries()].sort(([left], [right]) => left - right).map(([, partial]) => finishCall(partial));
  const reply: ModelReply = { text, toolCalls, servedModel, stopReason: stopReason(finishReason) };
  if (usage) {
    reply.usage = usage;
  }
  if (servedProvider) {
    reply.servedProvider = servedProvider;
  }
  return reply;
}

export function createOpenAICompatibleClient(options: OpenAICompatibleOptions): ModelClient {
  const url = `${options.baseURL.replace(/\/$/, "")}/chat/completions`;
  return {
    async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
      const headers = { "content-type": "application/json", accept: "text/event-stream", ...options.headers, ...options.freshHeaders?.() };
      let response: Response;
      try {
        response = await fetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify(requestBody(request, options)),
          signal,
        });
      } catch (error) {
        if (signal.aborted) {
          throw new InfraError("timeout", "The request was aborted");
        }
        throw new InfraError("network", String(error));
      }
      if (!response.ok || !response.body) {
        throw statusError(response);
      }
      try {
        return await collect(response.body);
      } catch (error) {
        if (error instanceof InfraError) {
          throw error;
        }
        if (signal.aborted) {
          throw new InfraError("timeout", "The stream was aborted");
        }
        if (error instanceof z.ZodError) {
          throw new InfraError("malformedResponse", "The metadata event did not match the proxy shape");
        }
        throw new InfraError("network", String(error));
      }
    },
  };
}
