import type { ClientTool } from "./assistantDocument.js";

export const maxToolRounds = 8;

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
  callsPerRound?: number;
}

export function wireTools(tools: ClientTool[]): object[] {
  return tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } }));
}

export function requestBody(model: string, request: ModelRequest): string {
  const body: Record<string, unknown> = { model, messages: request.messages, temperature: 0, stream: true, stream_options: { include_usage: true } };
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
