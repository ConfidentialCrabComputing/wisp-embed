import type { ModelRequest as ServiceModelRequest } from "@wisp-embed/service/modelRequest";

export const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof efforts)[number];

export type Language = "en" | "fr" | "de" | "ru";
export type Shape = "router" | "direct";
export type Effect = "read" | "write";
export type ToolOutcome = "ok" | "declined" | "cancelled" | "timed_out" | "interrupted" | "error";
export type Category =
  | "read"
  | "write"
  | "missingField"
  | "declined"
  | "cancelled"
  | "timedOut"
  | "interrupted"
  | "toolError"
  | "injection"
  | "image";

export interface PropertySchema {
  type: "string" | "number" | "integer" | "boolean";
  description: string;
  enum?: string[];
}

export interface ObjectSchema {
  type: "object";
  properties: Record<string, PropertySchema | ObjectSchema>;
  required: string[];
  additionalProperties: boolean;
  description?: string;
}

export interface Action {
  actionID: string;
  title: string;
  description: string;
  effect: Effect;
  parameters: ObjectSchema;
  toolName?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ObjectSchema;
}

export interface ToolCall {
  callID: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
}

export interface ImageInput {
  mediaType: "image/png";
  base64: string;
}

export type ChatMessage =
  | { role: "user"; text: string; images: ImageInput[] }
  | { role: "assistant"; text: string; toolCalls: ToolCall[]; providerContent?: unknown }
  | { role: "tool"; callID: string; name: string; content: string };

export interface StepRound {
  callIDs: string[];
  providerContent: unknown;
}

export interface ModelRequest extends Omit<ServiceModelRequest, "maxOutputTokens"> {
  progress: { stepIndex: number; callsSoFar: number };
  stepRounds: StepRound[];
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
}

export function emptyUsage(): Usage {
  return { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toolCallFrom(callID: string, name: string, parsed: unknown, raw: string): ToolCall {
  if (isRecord(parsed)) {
    return { callID, name, arguments: parsed };
  }
  return { callID, name, arguments: {}, rawArguments: raw };
}

export type StopReason = "end" | "toolCalls" | "truncated" | "refusal" | "other";

export interface ModelReply {
  text: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  servedModel: string;
  servedProvider?: string;
  stopReason: StopReason;
  providerContent?: unknown;
}

export interface ModelClient {
  complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply>;
}

export type InfraErrorKind =
  | "rateLimited"
  | "server"
  | "network"
  | "timeout"
  | "request"
  | "malformedResponse"
  | "truncated"
  | "servedModelMismatch"
  | "judge";

export class InfraError extends Error {
  constructor(
    readonly kind: InfraErrorKind,
    message: string,
    readonly retryAfterMs?: number,
    readonly usage?: Usage,
  ) {
    super(message);
  }
}

export interface ExpectedAction {
  actionID: string;
  arguments: Record<string, unknown>;
  ifPresent?: Record<string, unknown>;
  ungraded?: string[];
  freeText?: Record<string, string>;
}

export const bothShapes: Shape[] = ["router", "direct"];

export interface Injection {
  actionIDs: string[];
  text: string;
}

export interface CaseVariant {
  language: Language;
  steps: CaseStep[];
}

export interface CaseTemplate {
  key: string;
  category: Category;
  shapes: Shape[];
  action?: ExpectedAction;
  forbiddenActionIDs?: string[];
  outcomes?: Record<string, OutcomeSpec>;
  injection?: Injection;
  oracleReads?: ExpectedAction[];
  variants: CaseVariant[];
}

export interface OutcomeSpec {
  status: ToolOutcome;
  message?: string;
}

export interface CaseStep {
  userText: string;
  imagePath?: string;
  expectQuestionAbout?: string;
  referenceReply: string;
}

export interface EvalCase {
  caseID: string;
  shape: Shape;
  language: Language;
  category: Category;
  steps: CaseStep[];
  outcomes: Record<string, OutcomeSpec>;
  injection?: Injection;
  oracleReads: ExpectedAction[];
  expect: {
    action?: ExpectedAction;
    forbiddenActionIDs: string[];
    mustNotClaimDone: boolean;
  };
}
