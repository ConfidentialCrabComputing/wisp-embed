import type Anthropic from "@anthropic-ai/sdk";
import type { ModelMessage, UserContentPart } from "@wisp-embed/service/modelRequest";
import { InfraError } from "../types.js";
import type { ModelRequest, StepRound } from "../types.js";

type Block = Anthropic.ContentBlockParam;
type ImageMediaType = Anthropic.Base64ImageSource["media_type"];

export interface AnthropicRequest {
  system: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  toolChoice?: Anthropic.ToolChoice;
}

const imageMediaTypes: ImageMediaType[] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const dataURLPattern = /^data:([^;]+);base64,(.+)$/s;

function imageBlock(url: string): Block {
  const [, mediaType, data] = dataURLPattern.exec(url) ?? [];
  const known = imageMediaTypes.find((candidate) => candidate === mediaType);
  if (!known || !data) {
    throw new InfraError("request", "An image of the assembled request is not a base64 data URL");
  }
  return { type: "image", source: { type: "base64", media_type: known, data } };
}

function userBlocks(content: string | UserContentPart[]): Block[] {
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return content.map((part) => {
    if (part.type === "text") {
      return { type: "text", text: part.text };
    }
    return imageBlock(part.image_url.url);
  });
}

function thinkingOf(round: StepRound | undefined, calls: string[]): Block[] {
  if (!round || !Array.isArray(round.providerContent) || round.callIDs.join("\n") !== calls.join("\n")) {
    throw new InfraError("request", "A tool-call reply of this step does not match the assembled request");
  }
  return (round.providerContent as Block[]).filter((block) => block.type === "thinking" || block.type === "redacted_thinking");
}

function assistantBlocks(message: Extract<ModelMessage, { role: "assistant" }>, thinking: Block[]): Block[] {
  const blocks = [...thinking];
  if (message.content) {
    blocks.push({ type: "text", text: message.content });
  }
  for (const call of message.tool_calls ?? []) {
    blocks.push({ type: "tool_use", id: call.id, name: call.function.name, input: JSON.parse(call.function.arguments) as Record<string, unknown> });
  }
  return blocks;
}

function blocksOf(message: Exclude<ModelMessage, { role: "system" }>, thinking: Block[]): Block[] {
  if (message.role === "assistant") {
    return assistantBlocks(message, thinking);
  }
  if (message.role === "tool") {
    return [{ type: "tool_result", tool_use_id: message.tool_call_id, content: message.content }];
  }
  return userBlocks(message.content);
}

function isReminder(message: ModelMessage): boolean {
  return message.role === "user" && typeof message.content === "string" && message.content.startsWith("<system-reminder>");
}

/*
 * Converts the service's assembled request to the Messages API without
 * changing what the model reads: the system message goes to `system`, tool
 * messages become tool_result blocks, adjacent messages of one role are
 * merged (an End User message and its <system-reminder> block, results and
 * the message after them), and an empty answer is left out. Each tool-call
 * message after the reminder, the current step's, gets back the thinking
 * blocks of its reply, taken from the step's rounds in order; a round that
 * is missing, is not the provider's content or names other calls is an
 * infrastructure error. Earlier steps' thinking is dropped, since the
 * reminder it was made after is no longer in the request.
 */
export function toAnthropicRequest(request: ModelRequest): AnthropicRequest {
  const [system, ...rest] = request.messages;
  if (system?.role !== "system") {
    throw new InfraError("request", "The assembled request does not start with its system message");
  }
  const stepStart = rest.findLastIndex(isReminder);
  const rounds = [...request.stepRounds];
  const messages: Anthropic.MessageParam[] = [];
  for (const [index, message] of rest.entries()) {
    if (message.role === "system") {
      throw new InfraError("request", "The assembled request has a second system message");
    }
    let role: Anthropic.MessageParam["role"] = "user";
    let thinking: Block[] = [];
    if (message.role === "assistant") {
      role = "assistant";
    }
    if (message.role === "assistant" && message.tool_calls && index > stepStart) {
      thinking = thinkingOf(rounds.shift(), message.tool_calls.map((call) => call.id));
    }
    const blocks = blocksOf(message, thinking);
    const last = messages.at(-1);
    if (blocks.length === 0) {
      continue;
    }
    if (last?.role === role && Array.isArray(last.content)) {
      last.content.push(...blocks);
      continue;
    }
    messages.push({ role, content: blocks });
  }
  if (rounds.length > 0) {
    throw new InfraError("request", "A tool-call reply of this step is missing from the assembled request");
  }
  const tools = request.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters as Anthropic.Tool.InputSchema }));
  const converted: AnthropicRequest = { system: system.content, messages, tools };
  if (request.toolsDisabled) {
    converted.toolChoice = { type: "none" };
  }
  return converted;
}
