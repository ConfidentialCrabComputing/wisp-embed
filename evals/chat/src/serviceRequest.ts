import { randomUUID } from "node:crypto";
import path from "node:path";
import { readImageHeader } from "@usewisp/embed-protocol/imageHeader";
import { boundedToolOutcome, jsonObjectSchema, resultBytesPerCall, toolOutcomeSchema } from "@usewisp/embed-protocol/toolResult";
import { storedDocumentSchema } from "@wisp-embed/service/assistantDocument";
import type { AssistantDocument } from "@wisp-embed/service/assistantDocument";
import type { ContextBudget } from "@wisp-embed/service/contextWindow";
import type { StoredEntry } from "@wisp-embed/service/conversations";
import type { StoredImage } from "@wisp-embed/service/entryCodec";
import type { ModelMessage } from "@wisp-embed/service/modelRequest";
import { assembleRequest } from "@wisp-embed/service/requestAssembly";
import { toolsFor } from "./catalog.js";
import { filesHash, templateFor } from "./prompts.js";
import type { RequestEnvelope } from "./results.js";
import type { ImageInput, Shape, ToolCall } from "./types.js";

export const conversationEpoch = "2026-11-16T10:00:00.000Z";
export const contextBudget: ContextBudget = { contextTokens: 262_144, outputTokens: 8_192 };

export const envelopeFiles = [
  "packages/service/src/requestAssembly.ts",
  "packages/service/src/modelRequest.ts",
  "packages/service/src/servicePrompt.ts",
  "packages/service/src/untrustedText.ts",
  "packages/service/src/contextWindow.ts",
  "packages/service/src/entryCodec.ts",
  "packages/service/src/imageCheck.ts",
  "packages/protocol/src/toolResult.ts",
  "packages/protocol/src/imageHeader.ts",
  "evals/chat/src/serviceRequest.ts",
  "evals/chat/src/clients/anthropicMessages.ts",
  "evals/chat/src/clients/anthropicClient.ts",
  "evals/chat/src/clients/openaiCompatible.ts",
];

export function requestEnvelope(packageRoot: string): RequestEnvelope {
  return {
    hash: filesHash(path.join(packageRoot, "..", ".."), envelopeFiles),
    epoch: conversationEpoch,
    contextTokens: contextBudget.contextTokens,
    outputTokens: contextBudget.outputTokens,
    afterToolRoundLimit: "toolChoiceNone",
  };
}

export interface ServiceStore {
  entries: StoredEntry[];
  images: Map<number, StoredImage[]>;
  turnID: string;
}

export interface ResultText {
  callID: string;
  content: string;
}

export function evaluationAssistant(shape: Shape): AssistantDocument {
  return storedDocumentSchema.parse({
    name: `Tallybook ${shape}`,
    prompt: { template: templateFor(shape), variables: [] },
    model: "chat-evaluation",
    limits: { tokensPerEndUserPerDay: 1_000_000, concurrentTurnsPerEndUser: 1 },
    retentionMinutes: 60,
    allowedOrigins: [],
    dictation: false,
    clientTools: toolsFor(shape).map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters })),
  });
}

export function stepTime(stepIndex: number): string {
  return new Date(Date.parse(conversationEpoch) + stepIndex * 60_000).toISOString();
}

export function createStore(): ServiceStore {
  return { entries: [], images: new Map(), turnID: "" };
}

function append(store: ServiceStore, createdAt: string, content: StoredEntry["content"]): number {
  const sequence = store.entries.length + 1;
  store.entries.push({ sequence, turnID: store.turnID, createdAt, content });
  return sequence;
}

export function storeMessage(store: ServiceStore, text: string, images: ImageInput[], createdAt: string): void {
  store.turnID = randomUUID();
  if (images.length === 0) {
    append(store, createdAt, { kind: "endUserMessage", text });
    return;
  }
  const stored = images.map((image) => ({ mediaType: image.mediaType, bytes: Buffer.from(image.base64, "base64") }));
  const described = stored.map((image) => {
    const header = readImageHeader(image.bytes);
    if (typeof header === "string") {
      throw new Error(`An evaluation image is ${header}`);
    }
    return { mediaType: header.mediaType, byteLength: image.bytes.byteLength, width: header.width, height: header.height };
  });
  store.images.set(append(store, createdAt, { kind: "endUserMessage", text, images: described }), stored);
}

export function storeToolCalls(store: ServiceStore, text: string, calls: ToolCall[], createdAt: string): void {
  append(store, createdAt, { kind: "toolCalls", text, calls: calls.map((call) => ({ callID: call.callID, name: call.name, arguments: jsonObjectSchema.parse(call.arguments) })) });
}

export function storeResults(store: ServiceStore, results: ResultText[], createdAt: string): void {
  store.turnID = randomUUID();
  const outcomes = results.map((result) => ({ callID: result.callID, outcome: boundedToolOutcome(toolOutcomeSchema.parse(JSON.parse(result.content)), resultBytesPerCall(results.length)) }));
  append(store, createdAt, { kind: "toolResults", results: outcomes });
}

export function storeAnswer(store: ServiceStore, text: string, createdAt: string): void {
  append(store, createdAt, { kind: "assistantMessage", text });
}

export function assembledMessages(store: ServiceStore, document: AssistantDocument, now: string): ModelMessage[] {
  const snapshot = { turnID: store.turnID, entries: store.entries, contextualUpdates: [], historyStart: 0, images: store.images, documents: new Map() };
  const assembled = assembleRequest(snapshot, document, {}, new Date(now), contextBudget);
  if (!assembled || assembled.historyStart !== 0) {
    throw new Error("An evaluation conversation no longer fits the context budget whole");
  }
  return assembled.messages;
}
