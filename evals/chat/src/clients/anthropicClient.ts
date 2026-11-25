import Anthropic from "@anthropic-ai/sdk";
import { InfraError, toolCallFrom } from "../types.js";
import type { Effort, ModelClient, ModelReply, ModelRequest, StopReason, ToolCall, Usage } from "../types.js";
import { toAnthropicRequest } from "./anthropicMessages.js";
import { retryAfterFromHeaders } from "./retry.js";

export interface AnthropicOptions {
  model: string;
  effort: Effort;
  maxTokens: number;
  client: Anthropic;
}

export function toInfraError(error: unknown): InfraError {
  if (error instanceof InfraError) {
    return error;
  }
  if (error instanceof Anthropic.APIUserAbortError || error instanceof Anthropic.APIConnectionTimeoutError) {
    return new InfraError("timeout", error.message);
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new InfraError("network", error.message);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return new InfraError("rateLimited", error.message, retryAfterFromHeaders(error.headers));
  }
  if (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500) {
    return new InfraError("server", error.message);
  }
  if (error instanceof Anthropic.APIError) {
    return new InfraError("request", error.message);
  }
  return new InfraError("malformedResponse", String(error));
}

function stopReason(reason: Anthropic.Message["stop_reason"]): StopReason {
  const reasons: Record<string, StopReason> = { end_turn: "end", tool_use: "toolCalls", max_tokens: "truncated", refusal: "refusal" };
  return reasons[reason ?? ""] ?? "other";
}

export function usageFrom(usage: Anthropic.Usage): Usage {
  return { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cachedInputTokens: usage.cache_read_input_tokens ?? 0 };
}

function fromAnthropicMessage(response: Anthropic.Message): ModelReply {
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const block of response.content) {
    if (block.type === "text") {
      texts.push(block.text);
    }
    if (block.type === "tool_use") {
      toolCalls.push(toolCallFrom(block.id, block.name, block.input, JSON.stringify(block.input)));
    }
  }
  return {
    text: texts.join("\n"),
    toolCalls,
    servedModel: response.model,
    stopReason: stopReason(response.stop_reason),
    providerContent: response.content,
    usage: usageFrom(response.usage),
  };
}

export function createAnthropicClient(options: AnthropicOptions): ModelClient {
  return {
    async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
      try {
        const converted = toAnthropicRequest(request);
        const body: Anthropic.MessageCreateParamsNonStreaming = {
          model: options.model,
          max_tokens: options.maxTokens,
          system: converted.system,
          messages: converted.messages,
          tools: converted.tools,
          thinking: { type: "adaptive" },
          output_config: { effort: options.effort },
        };
        if (converted.toolChoice) {
          body.tool_choice = converted.toolChoice;
        }
        const response = await options.client.messages.create(body, { signal, maxRetries: 0 });
        return fromAnthropicMessage(response);
      } catch (error) {
        throw toInfraError(error);
      }
    },
  };
}
