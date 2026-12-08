import {
  emptyDraft,
  promptVariables,
  toDocument,
  toDraft,
} from "./assistantForm.js";
import type {
  AssistantDocument,
  ClientTool,
  Issue,
  Model,
} from "./assistantForm.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

export type ProposalState =
  | "waiting"
  | "applying"
  | "applied"
  | "refused"
  | "stale"
  | "uncertain"
  | "failed";

export interface Proposal {
  proposalID: string;
  assistantID: string | undefined;
  baseUpdatedAt: string | undefined;
  before: AssistantDocument | undefined;
  after: AssistantDocument;
  changes: FieldChange[];
  state: ProposalState;
  problem?: string;
  copilotNotTold?: boolean;
}

export interface FieldChange {
  label: string;
  before: string | undefined;
  after: string;
}

type Limit = keyof AssistantDocument["limits"];

const limitLabels: Record<Limit, string> = {
  tokensPerEndUserPerDay: "Tokens per End User per day",
  concurrentTurnsPerEndUser: "Concurrent Turns per End User",
  imageBytes: "Image size (bytes)",
  imagesPerMessage: "Images per message",
  documentBytes: "Document size (bytes)",
  documentsPerMessage: "Documents per message",
};

const limitNames = Object.keys(limitLabels).filter(
  (name): name is Limit => name in limitLabels,
);

const count = new Intl.NumberFormat("en");

function text(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (typeof value === "string") {
    return value;
  }
  return undefined;
}

function whole(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key];
  if (typeof value === "number") {
    return value;
  }
  return undefined;
}

function texts(
  args: Record<string, unknown>,
  key: string,
): string[] | undefined {
  const value = args[key];
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function tools(args: Record<string, unknown>): ClientTool[] | undefined {
  const value = args.clientTools;
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter(isRecord).map((tool) => {
    let parameters: Record<string, unknown> = {};
    if (isRecord(tool.parameters)) {
      parameters = tool.parameters;
    }
    return {
      name: text(tool, "name") ?? "",
      description: text(tool, "description") ?? "",
      parameters,
      timeoutSeconds: whole(tool, "timeoutSeconds") ?? 30,
    };
  });
}

export function newDocument(defaultModel: string): AssistantDocument {
  return toDocument(emptyDraft(defaultModel)).document;
}

export function proposedDocument(
  base: AssistantDocument,
  args: Record<string, unknown>,
): AssistantDocument {
  const limits = { ...base.limits };
  for (const name of limitNames) {
    limits[name] = whole(args, name) ?? limits[name];
  }
  const template = text(args, "promptTemplate") ?? base.prompt.template;
  let dictation = base.dictation;
  if (typeof args.dictation === "boolean") {
    dictation = args.dictation;
  }
  return {
    name: text(args, "name") ?? base.name,
    prompt: { template, variables: promptVariables(template) },
    model: text(args, "model") ?? base.model,
    clientTools: tools(args) ?? base.clientTools,
    limits,
    retentionMinutes: whole(args, "retentionMinutes") ?? base.retentionMinutes,
    allowedOrigins: texts(args, "allowedOrigins") ?? base.allowedOrigins,
    dictation,
  };
}

export function documentIssues(
  document: AssistantDocument,
  models: Model[],
): Issue[] {
  const { errors } = toDocument(toDraft(document));
  const issues = Object.entries(errors).map(([path, message]) => ({
    path,
    message,
  }));
  if (!models.some((model) => model.modelID === document.model)) {
    issues.push({
      path: "model",
      message: `The model is not offered. Use one of: ${models.map((model) => model.modelID).join(", ")}.`,
    });
  }
  return issues;
}

function toolsSummary(clientTools: ClientTool[]): string {
  if (clientTools.length === 0) {
    return "None";
  }
  return clientTools.map((tool) => tool.name).join(", ");
}

function listed(values: string[]): string {
  if (values.length === 0) {
    return "None";
  }
  return values.join(", ");
}

function onOff(value: boolean): string {
  if (value) {
    return "On";
  }
  return "Off";
}

function fieldsOf(
  document: AssistantDocument,
  models: Model[],
): Record<string, string> {
  const modelLabel =
    models.find((model) => model.modelID === document.model)?.label ??
    document.model;
  const fields: Record<string, string> = {
    Name: document.name,
    Model: modelLabel,
    Prompt: document.prompt.template,
    "Client Tools": toolsSummary(document.clientTools),
  };
  for (const name of limitNames) {
    fields[limitLabels[name]] = count.format(document.limits[name]);
  }
  fields["Retention (minutes)"] = count.format(document.retentionMinutes);
  fields["Allowed origins"] = listed(document.allowedOrigins);
  fields.Dictation = onOff(document.dictation);
  return fields;
}

export function changedFields(
  before: AssistantDocument | undefined,
  after: AssistantDocument,
  models: Model[],
): FieldChange[] {
  if (before === undefined) {
    return Object.entries(fieldsOf(after, models)).map(([label, value]) => ({
      label,
      before: undefined,
      after: value,
    }));
  }
  const old = fieldsOf(before, models);
  const changes: FieldChange[] = [];
  for (const [label, value] of Object.entries(fieldsOf(after, models))) {
    if (old[label] !== value) {
      changes.push({ label, before: old[label], after: value });
    }
  }
  const toolsEdited =
    JSON.stringify(before.clientTools) !== JSON.stringify(after.clientTools);
  if (toolsEdited && old["Client Tools"] === toolsSummary(after.clientTools)) {
    changes.push({
      label: "Client Tools",
      before: old["Client Tools"],
      after: `${toolsSummary(after.clientTools)} (definitions changed)`,
    });
  }
  return changes;
}

function failureOf(outcome: Outcome<unknown>): string {
  if (outcome.kind === "invalid") {
    return outcome.issues
      .map((issue) => `${issue.path}: ${issue.message}`)
      .join("; ");
  }
  if (outcome.kind === "refused") {
    return refusalMessage(outcome);
  }
  return "The service did not confirm the result.";
}

export interface Decision {
  state: "applied" | "stale" | "uncertain" | "failed";
  assistantID?: string;
  problem?: string;
}

function notSaved(outcome: Outcome<unknown>): Decision {
  if (outcome.kind === "unknown") {
    return { state: "uncertain" };
  }
  return { state: "failed", problem: failureOf(outcome) };
}

export async function applyProposal(
  api: ManagementAPI,
  proposal: Proposal,
): Promise<Decision> {
  if (proposal.assistantID === undefined) {
    const created = await api.createAssistant(proposal.after);
    if (created.kind !== "ok") {
      return notSaved(created);
    }
    return { state: "applied", assistantID: created.value.assistantID };
  }
  const current = await api.readAssistant(proposal.assistantID);
  if (current.kind !== "ok") {
    return { state: "failed", problem: failureOf(current) };
  }
  if (current.value.updatedAt !== proposal.baseUpdatedAt) {
    return { state: "stale" };
  }
  const saved = await api.replaceAssistant(
    proposal.assistantID,
    proposal.after,
  );
  if (saved.kind !== "ok") {
    return notSaved(saved);
  }
  return { state: "applied", assistantID: proposal.assistantID };
}
