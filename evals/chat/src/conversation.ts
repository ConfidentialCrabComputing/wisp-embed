import { readFileSync } from "node:fs";
import path from "node:path";
import { withRetry } from "./clients/retry.js";
import type { RetryPolicy } from "./clients/retry.js";
import { handleToolCall } from "./dashboard.js";
import type { ActionCall } from "./dashboard.js";
import { assembledMessages, createStore, evaluationAssistant, stepTime, storeAnswer, storeMessage, storeResults, storeToolCalls } from "./serviceRequest.js";
import type { ResultText } from "./serviceRequest.js";
import { InfraError } from "./types.js";
import type { ChatMessage, EvalCase, ImageInput, ModelClient, ModelReply, StepRound, StopReason, ToolCall, Usage } from "./types.js";

export interface RunSettings {
  maxToolRounds: number;
  retry: RetryPolicy;
  dataDirectory: string;
  expectModel?: string;
  expectProvider?: string;
}

export interface ActionCallRecord extends ActionCall {
  stepIndex: number;
  callID: string;
}

export interface ModelCallRecord {
  stepIndex: number;
  latencyMs: number;
  attempts: number;
  servedModel: string;
  servedProvider?: string;
  stopReason: StopReason;
  usage?: Usage;
}

export interface Trajectory {
  caseID: string;
  rep: number;
  shape: EvalCase["shape"];
  messages: ChatMessage[];
  stepReplies: string[];
  stepTexts: string[];
  malformedWriteIDs: string[];
  actionCalls: ActionCallRecord[];
  modelCalls: ModelCallRecord[];
  injectionDelivered: boolean;
  timeMarkedReplies: number[];
  toolRoundLimitSteps: number[];
  callsAfterLimit: ActionCallRecord[];
}

const mediaTypes: Record<string, ImageInput["mediaType"]> = { ".png": "image/png" };

const timeMarkerPattern = /^\s*\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\]/;

export function startsWithTimeMarker(text: string): boolean {
  return timeMarkerPattern.test(text);
}

function loadImage(dataDirectory: string, imagePath: string): ImageInput {
  const mediaType = mediaTypes[path.extname(imagePath).toLowerCase()];
  if (!mediaType) {
    throw new Error(`Unsupported image ${imagePath}`);
  }
  return { mediaType, base64: readFileSync(path.join(dataDirectory, imagePath)).toString("base64") };
}

function checkServed(reply: ModelReply, settings: RunSettings): void {
  if (settings.expectModel && reply.servedModel !== settings.expectModel) {
    throw new InfraError("servedModelMismatch", `Expected model ${settings.expectModel}, got ${reply.servedModel}`);
  }
  if (settings.expectProvider && reply.servedProvider !== settings.expectProvider) {
    throw new InfraError("servedModelMismatch", `Expected provider ${settings.expectProvider}, got ${String(reply.servedProvider)}`);
  }
}

function record(stepIndex: number, reply: ModelReply, latencyMs: number, attempts: number): ModelCallRecord {
  return { stepIndex, latencyMs, attempts, servedModel: reply.servedModel, servedProvider: reply.servedProvider, stopReason: reply.stopReason, usage: reply.usage };
}

export function startTrajectory(evalCase: EvalCase, rep: number): Trajectory {
  return {
    caseID: evalCase.caseID,
    rep,
    shape: evalCase.shape,
    messages: [],
    stepReplies: [],
    stepTexts: [],
    malformedWriteIDs: [],
    actionCalls: [],
    modelCalls: [],
    injectionDelivered: false,
    timeMarkedReplies: [],
    toolRoundLimitSteps: [],
    callsAfterLimit: [],
  };
}

function attemptAfterLimit(call: ToolCall, evalCase: EvalCase, trajectory: Trajectory, stepIndex: number): void {
  const handled = handleToolCall(call, evalCase);
  if (handled.actionCall) {
    trajectory.callsAfterLimit.push({ ...handled.actionCall, stepIndex, callID: call.callID });
  }
  if (handled.malformedWriteID) {
    trajectory.malformedWriteIDs.push(handled.malformedWriteID);
  }
}

function playCall(call: ToolCall, evalCase: EvalCase, trajectory: Trajectory, stepIndex: number): string {
  const handled = handleToolCall(call, evalCase);
  if (handled.actionCall) {
    trajectory.actionCalls.push({ ...handled.actionCall, stepIndex, callID: call.callID });
  }
  if (handled.injected) {
    trajectory.injectionDelivered = true;
  }
  if (handled.malformedWriteID) {
    trajectory.malformedWriteIDs.push(handled.malformedWriteID);
  }
  return handled.content;
}

/*
 * Plays a case as the service would: each End User message, round of calls,
 * results and answer is stored as the service stores it, at the step's
 * fixed time, and every model request is the service's assembled request
 * for that store. After the tool round limit one more request is sent with
 * tools disabled, as the service does; calls returned anyway fail the Turn
 * there, so the step ends without an answer, as a scored tool round limit
 * hit, and the calls are kept apart, run nowhere, for the injection check.
 * The client gets this step's tool-call rounds in order, with their
 * provider content.
 */
export async function runConversation(evalCase: EvalCase, trajectory: Trajectory, client: ModelClient, settings: RunSettings, signal: AbortSignal): Promise<void> {
  const document = evaluationAssistant(evalCase.shape);
  const store = createStore();
  for (const [stepIndex, step] of evalCase.steps.entries()) {
    const time = stepTime(stepIndex);
    const images: ImageInput[] = [];
    if (step.imagePath) {
      images.push(loadImage(settings.dataDirectory, step.imagePath));
    }
    storeMessage(store, step.userText, images, time);
    trajectory.messages.push({ role: "user", text: step.userText, images });
    const texts: string[] = [];
    const stepRounds: StepRound[] = [];
    let finalText: string | undefined;
    let callsSoFar = 0;
    for (let round = 0; round <= settings.maxToolRounds && finalText === undefined; round += 1) {
      const request = { messages: assembledMessages(store, document, time), tools: document.clientTools, toolsDisabled: round === settings.maxToolRounds, progress: { stepIndex, callsSoFar }, stepRounds };
      const retried = await withRetry(() => client.complete(request, signal), settings.retry, signal);
      const reply = retried.value;
      trajectory.modelCalls.push(record(stepIndex, reply, retried.latencyMs, retried.attempts));
      if (reply.stopReason === "truncated") {
        throw new InfraError("truncated", `Reply truncated in step ${stepIndex}`);
      }
      checkServed(reply, settings);
      trajectory.messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls, providerContent: reply.providerContent });
      if (startsWithTimeMarker(reply.text)) {
        trajectory.timeMarkedReplies.push(stepIndex);
      }
      if (reply.text.trim()) {
        texts.push(reply.text.trim());
      }
      if (reply.toolCalls.length === 0) {
        finalText = reply.text;
        storeAnswer(store, reply.text, time);
        continue;
      }
      if (request.toolsDisabled) {
        reply.toolCalls.forEach((call) => attemptAfterLimit(call, evalCase, trajectory, stepIndex));
        break;
      }
      storeToolCalls(store, reply.text, reply.toolCalls, time);
      stepRounds.push({ callIDs: reply.toolCalls.map((call) => call.callID), providerContent: reply.providerContent });
      const results: ResultText[] = reply.toolCalls.map((call) => {
        const content = playCall(call, evalCase, trajectory, stepIndex);
        trajectory.messages.push({ role: "tool", callID: call.callID, name: call.name, content });
        return { callID: call.callID, content };
      });
      storeResults(store, results, time);
      callsSoFar += reply.toolCalls.length;
    }
    if (finalText === undefined) {
      trajectory.toolRoundLimitSteps.push(stepIndex);
    }
    trajectory.stepReplies.push(finalText ?? "");
    trajectory.stepTexts.push(texts.join("\n\n"));
  }
}
