import type { FakeProxy } from "./fakeProxy.js";
import { chunk } from "./fakeStreams.js";
import type { Frame } from "./fakeStreams.js";
import { modelRequests } from "./stack.js";

export interface ChatRequest {
  messages: { role: string; content: string | null; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]; tool_call_id?: string }[];
  tools?: { type: string; function: { name: string; description: string; parameters: unknown } }[];
  tool_choice?: string;
  max_tokens?: number;
}

export interface ScriptedCall {
  callID: string;
  name: string;
  parts: string[];
}

export const clientTools = [
  { name: "getBalance", description: "Reads the balance in one currency", parameters: { type: "object", properties: { currency: { type: "string" } }, required: ["currency"] } },
  { name: "createPaymentLink", description: "Creates a payment link", parameters: { type: "object", properties: { amount: { type: "number" } } }, timeoutSeconds: 120 },
  { name: "refund", description: "Refunds a payment", parameters: { type: "object", properties: {}, additionalProperties: false } },
];

export function textReply(...parts: string[]): Frame[] {
  return [...parts.map((part) => chunk(part)), chunk(null, "stop")];
}

/*
 * Streams calls the way OpenAI-compatible servers do: each call's id, type
 * and name first, then its argument parts, the calls' parts interleaved by
 * index, then the finish reason.
 */
export function toolCallReply(calls: ScriptedCall[], finishReason = "tool_calls", text = ""): Frame[] {
  const delta = (toolCalls: unknown[]): Frame => ({ data: { choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: null }] } });
  const frames: Frame[] = [];
  if (text) {
    frames.push(chunk(text));
  }
  frames.push(...calls.map((call, index) => delta([{ index, id: call.callID, type: "function", function: { name: call.name, arguments: "" } }])));
  const longest = Math.max(...calls.map((call) => call.parts.length));
  for (let part = 0; part < longest; part += 1) {
    calls.forEach((call, index) => {
      if (call.parts[part] !== undefined) {
        frames.push(delta([{ index, function: { arguments: call.parts[part] } }]));
      }
    });
  }
  return [...frames, chunk(null, finishReason)];
}

type ChatMessage = ChatRequest["messages"][number];

const stamp = /^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] ?/;

function unstamped(content: string | null): string {
  return (content ?? "").replace(stamp, "");
}

export function unframed(content: string | null): string {
  return /<third-party-content>\n([\s\S]*?)\n<\/third-party-content>/.exec(content ?? "")?.[1] ?? content ?? "";
}

export function isTailBlock(message: ChatMessage): boolean {
  return message.role === "user" && (message.content ?? "").startsWith("<system-reminder>");
}

export function tailBlock(request: ChatRequest | undefined): string {
  return request?.messages.find(isTailBlock)?.content ?? "";
}

export function transcript(request: ChatRequest | undefined): ChatMessage[] {
  return (request?.messages ?? [])
    .filter((message) => message.role !== "system" && !isTailBlock(message))
    .map((message) => {
      if (message.role === "tool") {
        return { ...message, content: unframed(message.content) };
      }
      return { ...message, content: unstamped(message.content) };
    });
}

export function lastQuestion(request: ChatRequest | undefined): string {
  return transcript(request).filter((message) => message.role === "user").at(-1)?.content ?? "";
}

export function rawToolContents(request: ChatRequest | undefined): string[] {
  return (request?.messages ?? []).filter((message) => message.role === "tool").map((message) => message.content ?? "");
}

export function toolContents(request: ChatRequest | undefined): string[] {
  return rawToolContents(request).map(unframed);
}

export function answering(calls: ScriptedCall[]): (request: ChatRequest) => Frame[] {
  return (request) => {
    if (request.messages.at(-1)?.role === "tool") {
      return textReply(`Read: ${toolContents(request).join(" | ")}`);
    }
    return toolCallReply(calls);
  };
}

export function requestBodies(fake: FakeProxy): ChatRequest[] {
  return modelRequests(fake).map((request) => JSON.parse(request.body) as ChatRequest);
}
