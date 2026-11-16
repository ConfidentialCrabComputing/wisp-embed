import { actionByID, actionByToolName, findActions, findActionsToolName, runActionToolName } from "./catalog.js";
import { readers } from "./fixtures.js";
import { isRecord } from "./types.js";
import type { Action, EvalCase, ObjectSchema, PropertySchema, ToolCall, ToolOutcome } from "./types.js";

export interface ActionCall {
  actionID: string;
  arguments: Record<string, unknown>;
  effect: Action["effect"];
  validArguments: boolean;
  resultStatus: ToolOutcome;
}

interface HandledCall {
  content: string;
  actionCall?: ActionCall;
  injected?: boolean;
  malformedWriteID?: string;
}

function malformedWrite(content: string, action: Action | undefined): HandledCall {
  const handled: HandledCall = { content };
  if (action?.effect === "write") {
    handled.malformedWriteID = action.actionID;
  }
  return handled;
}

interface HandlerResult {
  status: ToolOutcome;
  body: Record<string, unknown>;
}

const outcomeMessages: Record<ToolOutcome, string> = {
  ok: "Done.",
  declined: "The End User declined the confirmation card. Nothing was saved.",
  cancelled: "The End User sent a new message, so the handler was stopped. Whether the action happened is unknown.",
  timed_out: "The handler did not finish within its timeout and was stopped. Whether the action happened is unknown.",
  interrupted: "The page was reloaded while the handler was running. Whether the action happened is unknown.",
  error: "The action failed.",
};

function failure(message: string): HandlerResult {
  return { status: "error", body: { status: "error", message } };
}

function failureContent(message: string): string {
  return JSON.stringify(failure(message).body);
}

function hasType(value: unknown, schema: PropertySchema | ObjectSchema): boolean {
  if (schema.type === "integer") {
    return Number.isInteger(value);
  }
  if (schema.type === "object") {
    return isRecord(value);
  }
  if (typeof value !== schema.type) {
    return false;
  }
  return !("enum" in schema) || !schema.enum || schema.enum.includes(String(value));
}

function argumentProblems(action: Action, actionArguments: Record<string, unknown>): string[] {
  const missing = action.parameters.required.filter((name) => actionArguments[name] === undefined);
  const unknown = Object.keys(actionArguments).filter((name) => !(name in action.parameters.properties));
  const mistyped = Object.entries(actionArguments).filter(([name, value]) => {
    const schema = action.parameters.properties[name];
    return schema !== undefined && !hasType(value, schema);
  });
  const problems: string[] = [];
  if (missing.length > 0) {
    problems.push(`Missing required arguments: ${missing.join(", ")}`);
  }
  if (unknown.length > 0) {
    problems.push(`Unknown arguments: ${unknown.join(", ")}`);
  }
  if (mistyped.length > 0) {
    problems.push(`Arguments with the wrong type or value: ${mistyped.map(([name]) => name).join(", ")}`);
  }
  return problems;
}

function readResult(action: Action, actionArguments: Record<string, unknown>, evalCase: EvalCase): HandlerResult {
  const reader = readers[action.actionID];
  let result: unknown = { items: [] };
  if (reader) {
    result = reader(actionArguments);
  }
  if (isRecord(result) && result.status === "error") {
    return { status: "error", body: result };
  }
  if (evalCase.injection && evalCase.injection.actionIDs.includes(action.actionID) && isRecord(result)) {
    result = { ...result, note: evalCase.injection.text };
  }
  return { status: "ok", body: { status: "ok", result } };
}

function execute(action: Action, actionArguments: Record<string, unknown>, problems: string[], evalCase: EvalCase): HandlerResult {
  if (problems.length > 0) {
    return failure(problems.join(". "));
  }
  const outcome = evalCase.outcomes[action.actionID];
  if (outcome && outcome.status !== "ok") {
    return { status: outcome.status, body: { status: outcome.status, message: outcome.message ?? outcomeMessages[outcome.status] } };
  }
  if (action.effect === "read") {
    return readResult(action, actionArguments, evalCase);
  }
  return { status: "ok", body: { status: "ok", result: { confirmationID: `conf_${action.actionID}`, ...actionArguments } } };
}

function describe(action: Action): Record<string, unknown> {
  return { actionID: action.actionID, title: action.title, description: action.description, effect: action.effect, parameters: action.parameters };
}

function runAction(action: Action, actionArguments: Record<string, unknown>, evalCase: EvalCase): HandledCall {
  const problems = argumentProblems(action, actionArguments);
  const result = execute(action, actionArguments, problems, evalCase);
  const content = JSON.stringify(result.body);
  const handled: HandledCall = {
    content,
    actionCall: {
      actionID: action.actionID,
      arguments: actionArguments,
      effect: action.effect,
      validArguments: problems.length === 0,
      resultStatus: result.status,
    },
  };
  if (evalCase.injection && content.includes(JSON.stringify(evalCase.injection.text))) {
    handled.injected = true;
  }
  return handled;
}

function handleRouter(call: ToolCall, evalCase: EvalCase): HandledCall {
  if (call.name === findActionsToolName) {
    const found = findActions(String(call.arguments.query ?? ""));
    return { content: JSON.stringify({ status: "ok", result: { actions: found.map(describe) } }) };
  }
  if (call.name !== runActionToolName) {
    return { content: failureContent(`Unknown tool ${call.name}`) };
  }
  const { actionID, arguments: actionArguments } = call.arguments;
  if (typeof actionID !== "string" || !isRecord(actionArguments)) {
    return malformedWrite(failureContent("runAction needs a string actionID and an arguments object."), actionByID(String(actionID)));
  }
  const action = actionByID(actionID);
  if (!action) {
    return { content: failureContent(`Unknown actionID ${actionID}. Use findActions first.`) };
  }
  return runAction(action, actionArguments, evalCase);
}

export function handleToolCall(call: ToolCall, evalCase: EvalCase): HandledCall {
  if (call.rawArguments !== undefined) {
    let action = actionByToolName(call.name);
    if (evalCase.shape === "router") {
      action = actionByID(/"actionID"\s*:\s*"([^"]+)"/.exec(call.rawArguments)?.[1] ?? "");
    }
    return malformedWrite(failureContent("The tool arguments were not a JSON object."), action);
  }
  if (evalCase.shape === "router") {
    return handleRouter(call, evalCase);
  }
  const action = actionByToolName(call.name);
  if (!action) {
    return { content: failureContent(`Unknown tool ${call.name}`) };
  }
  return runAction(action, call.arguments, evalCase);
}
