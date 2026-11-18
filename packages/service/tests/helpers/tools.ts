import { chunk } from "./fakeProxy.js";
import type { FakeProxy, Frame } from "./fakeProxy.js";
import { modelRequests } from "./stack.js";

export interface ChatRequest {
  messages: { role: string; content: string | null; tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]; tool_call_id?: string }[];
  tools?: { type: string; function: { name: string; description: string; parameters: unknown } }[];
  tool_choice?: string;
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

export function toolContents(request: ChatRequest | undefined): string[] {
  return (request?.messages ?? []).filter((message) => message.role === "tool").map((message) => message.content ?? "");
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
