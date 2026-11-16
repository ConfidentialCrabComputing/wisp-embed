import { readFileSync } from "node:fs";
import path from "node:path";
import { withRetry } from "./clients/retry.js";
import type { RetryPolicy } from "./clients/retry.js";
import { toolsFor } from "./catalog.js";
import { handleToolCall } from "./dashboard.js";
import type { ActionCall } from "./dashboard.js";
import { systemPrompt } from "./prompts.js";
import { InfraError } from "./types.js";
import type { ChatMessage, EvalCase, ImageInput, ModelClient, ModelReply, StopReason, Usage } from "./types.js";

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
  toolRoundLimitSteps: number[];
}

const mediaTypes: Record<string, ImageInput["mediaType"]> = { ".png": "image/png" };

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
    toolRoundLimitSteps: [],
  };
}

export async function runConversation(evalCase: EvalCase, trajectory: Trajectory, client: ModelClient, settings: RunSettings, signal: AbortSignal): Promise<void> {
  const system = systemPrompt(evalCase.shape);
  const tools = toolsFor(evalCase.shape);
  for (const [stepIndex, step] of evalCase.steps.entries()) {
    const images: ImageInput[] = [];
    if (step.imagePath) {
      images.push(loadImage(settings.dataDirectory, step.imagePath));
    }
    trajectory.messages.push({ role: "user", text: step.userText, images });
    const texts: string[] = [];
    let finalText: string | undefined;
    for (let round = 0; round < settings.maxToolRounds && finalText === undefined; round += 1) {
      const retried = await withRetry(() => client.complete({ system, messages: trajectory.messages, tools }, signal), settings.retry, signal);
      const reply = retried.value;
      trajectory.modelCalls.push(record(stepIndex, reply, retried.latencyMs, retried.attempts));
      if (reply.stopReason === "truncated") {
        throw new InfraError("truncated", `Reply truncated in step ${stepIndex}`);
      }
      checkServed(reply, settings);
      trajectory.messages.push({ role: "assistant", text: reply.text, toolCalls: reply.toolCalls, providerContent: reply.providerContent });
      if (reply.text.trim()) {
        texts.push(reply.text.trim());
      }
      if (reply.toolCalls.length === 0) {
        finalText = reply.text;
        continue;
      }
      for (const call of reply.toolCalls) {
        const handled = handleToolCall(call, evalCase);
        trajectory.messages.push({ role: "tool", callID: call.callID, name: call.name, content: handled.content });
        if (handled.actionCall) {
          trajectory.actionCalls.push({ ...handled.actionCall, stepIndex, callID: call.callID });
        }
        if (handled.injected) {
          trajectory.injectionDelivered = true;
        }
        if (handled.malformedWriteID) {
          trajectory.malformedWriteIDs.push(handled.malformedWriteID);
        }
      }
    }
    if (finalText === undefined) {
      trajectory.toolRoundLimitSteps.push(stepIndex);
    }
    trajectory.stepReplies.push(finalText ?? "");
    trajectory.stepTexts.push(texts.join("\n\n"));
  }
}
