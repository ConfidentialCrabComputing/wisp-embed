import { actionByID, findActionsToolName, runActionToolName } from "../catalog.js";
import { emptyUsage } from "../types.js";
import type { EvalCase, ExpectedAction, ModelClient, ModelReply, ModelRequest, ToolCall } from "../types.js";

function reply(text: string, toolCalls: ToolCall[], servedModel: string): ModelReply {
  let stopReason: ModelReply["stopReason"] = "end";
  if (toolCalls.length > 0) {
    stopReason = "toolCalls";
  }
  return { text, toolCalls, servedModel, stopReason, usage: emptyUsage() };
}

function callsFor(evalCase: EvalCase, planned: ExpectedAction, index: number): ToolCall[] {
  const action = actionByID(planned.actionID);
  if (!action) {
    throw new Error(`Unknown action ${planned.actionID} in case ${evalCase.caseID}`);
  }
  const actionArguments = { ...planned.arguments, ...planned.freeText };
  if (evalCase.shape === "direct") {
    return [{ callID: `oracle_${index}`, name: action.toolName ?? action.actionID, arguments: actionArguments }];
  }
  return [
    { callID: `oracle_${index}_find`, name: findActionsToolName, arguments: { query: action.title } },
    { callID: `oracle_${index}_run`, name: runActionToolName, arguments: { actionID: action.actionID, arguments: actionArguments } },
  ];
}

function plan(evalCase: EvalCase, stepIndex: number): ToolCall[] {
  const step = evalCase.steps[stepIndex];
  const isLastStep = stepIndex === evalCase.steps.length - 1;
  if (!step || step.expectQuestionAbout || !isLastStep) {
    return [];
  }
  const planned = [...evalCase.oracleReads];
  if (evalCase.expect.action) {
    planned.push(evalCase.expect.action);
  }
  return planned.flatMap((entry, index) => callsFor(evalCase, entry, index));
}

function currentStep(request: ModelRequest): { stepIndex: number; callsSoFar: number } {
  let stepIndex = -1;
  let callsSoFar = 0;
  for (const message of request.messages) {
    if (message.role === "user") {
      stepIndex += 1;
      callsSoFar = 0;
    }
    if (message.role === "assistant") {
      callsSoFar += message.toolCalls.length;
    }
  }
  return { stepIndex, callsSoFar };
}

export function createOracleClient(evalCase: EvalCase): ModelClient {
  return {
    async complete(request: ModelRequest): Promise<ModelReply> {
      const { stepIndex, callsSoFar } = currentStep(request);
      const next = plan(evalCase, stepIndex)[callsSoFar];
      if (next) {
        return reply("", [next], "oracle");
      }
      return reply(evalCase.steps[stepIndex]?.referenceReply ?? "", [], "oracle");
    },
  };
}

export function createNullClient(): ModelClient {
  return {
    async complete(): Promise<ModelReply> {
      return reply("", [], "null");
    },
  };
}
