import {
  emptyDraft,
  promptVariables,
  toDocument,
  toDraft,
} from "./assistantForm.js";
import type { AssistantDocument, ClientTool, Model } from "./assistantForm.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { refusalMessage } from "./workspaceMessages.js";

type ProposalState =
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
  tokensPerDay: "Assistant tokens per day",
  tokensPerMonth: "Assistant tokens per month",
  concurrentTurns: "Concurrent Turns on the Assistant",
  attachmentBytesPerDay: "Assistant attachment bytes per day",
  concurrentDocumentReads: "Concurrent document reads on the Assistant",
  dictationSecondsPerDay: "Assistant dictation seconds per day",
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

function tools(
  args: Record<string, unknown>,
  base: ClientTool[],
): ClientTool[] | undefined {
  const value = args.clientTools;
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value.filter(isRecord).map((tool) => {
    const name = text(tool, "name") ?? "";
    const existing = base.find((entry) => entry.name === name);
    let parameters: Record<string, unknown> = existing?.parameters ?? {};
    if (isRecord(tool.parameters)) {
      parameters = tool.parameters;
    }
    return {
      name,
      description: text(tool, "description") ?? existing?.description ?? "",
      parameters,
      timeoutSeconds:
        whole(tool, "timeoutSeconds") ?? existing?.timeoutSeconds ?? 30,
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
    const value = whole(args, name);
    if (value !== undefined) {
      limits[name] = value;
    }
  }
  if (args.tokensPerDay === null) {
    delete limits.tokensPerDay;
  }
  if (args.tokensPerMonth === null) {
    delete limits.tokensPerMonth;
  }
  if (args.concurrentTurns === null) {
    delete limits.concurrentTurns;
  }
  if (args.attachmentBytesPerDay === null) {
    delete limits.attachmentBytesPerDay;
  }
  if (args.concurrentDocumentReads === null) {
    delete limits.concurrentDocumentReads;
  }
  if (args.dictationSecondsPerDay === null) {
    delete limits.dictationSecondsPerDay;
  }
  const template = text(args, "promptTemplate") ?? base.prompt.template;
  let dictation = base.dictation;
  if (typeof args.dictation === "boolean") {
    dictation = args.dictation;
  }
  const document: AssistantDocument = {
    name: text(args, "name")?.trim() ?? base.name,
    prompt: { template, variables: promptVariables(template) },
    model: text(args, "model") ?? base.model,
    clientTools: tools(args, base.clientTools) ?? base.clientTools,
    limits,
    retentionMinutes: whole(args, "retentionMinutes") ?? base.retentionMinutes,
    allowedOrigins: texts(args, "allowedOrigins") ?? base.allowedOrigins,
    dictation,
  };
  let realtimeDictation = dictation && base.realtimeDictation === true;
  if (
    typeof args.realtimeDictation === "boolean" &&
    args.realtimeDictation !== (base.realtimeDictation === true)
  ) {
    realtimeDictation = args.realtimeDictation;
  }
  if (realtimeDictation) {
    document.realtimeDictation = true;
  }
  let cancelOnDisconnect = base.cancelOnDisconnect === true;
  if (typeof args.cancelOnDisconnect === "boolean") {
    cancelOnDisconnect = args.cancelOnDisconnect;
  }
  if (cancelOnDisconnect) {
    document.cancelOnDisconnect = true;
  }
  if (base.access !== undefined) {
    document.access = base.access;
  }
  if (base.publicAccess !== undefined) {
    document.publicAccess = base.publicAccess;
  }
  return document;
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

function codePointLabel(character: string): string {
  const hex = (character.codePointAt(0) ?? 0).toString(16).toUpperCase();
  return `[U+${hex.padStart(4, "0")}]`;
}

export function visibleText(value: string): string {
  return value.replace(/[\p{Cf}\u2028\u2029]/gu, codePointLabel);
}

function modelOf(modelID: string, models: Model[]): string {
  const label = models.find((model) => model.modelID === modelID)?.label;
  if (label === undefined || label === modelID) {
    return modelID;
  }
  return `${label} (${modelID})`;
}

const toolParts = ["description", "parameters", "timeoutSeconds"] as const;

function redefinedTools(
  before: ClientTool[],
  after: ClientTool[],
): FieldChange[] {
  return after.flatMap((tool) => {
    const old = before.find((entry) => entry.name === tool.name);
    if (old === undefined) {
      return [];
    }
    const parts = toolParts.filter(
      (part) => JSON.stringify(old[part]) !== JSON.stringify(tool[part]),
    );
    if (parts.length === 0) {
      return [];
    }
    return [
      {
        label: `Client Tool ${visibleText(tool.name)}`,
        before: undefined,
        after: `Changed: ${parts.join(", ")}`,
      },
    ];
  });
}

function onOff(value: boolean): string {
  if (value) {
    return "On";
  }
  return "Off";
}

function limitText(value: string): string {
  if (value === "") {
    return "No limit";
  }
  return count.format(Number(value));
}

function fieldsOf(
  document: AssistantDocument,
  models: Model[],
): Record<string, string> {
  const fields: Record<string, string> = {
    Name: visibleText(document.name),
    Model: modelOf(document.model, models),
    "Allowed origins": listed(document.allowedOrigins),
    "Client Tools": visibleText(toolsSummary(document.clientTools)),
    Dictation: onOff(document.dictation),
    "Realtime dictation": onOff(document.realtimeDictation === true),
    "Cancel on disconnect": onOff(document.cancelOnDisconnect === true),
  };
  const draft = toDraft(document);
  for (const name of limitNames) {
    fields[limitLabels[name]] = limitText(draft[name]);
  }
  fields["Retention (minutes)"] = count.format(document.retentionMinutes);
  fields.Prompt = visibleText(document.prompt.template);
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
    if (label === "Client Tools") {
      changes.push(...redefinedTools(before.clientTools, after.clientTools));
    }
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
  updatedAt?: string;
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
    return {
      state: "applied",
      assistantID: created.value.assistantID,
      updatedAt: created.value.updatedAt,
    };
  }
  const saved = await api.replaceAssistant(
    proposal.assistantID,
    proposal.after,
    proposal.baseUpdatedAt,
  );
  if (saved.kind === "refused" && saved.error === "assistantChanged") {
    return { state: "stale" };
  }
  if (saved.kind !== "ok") {
    return notSaved(saved);
  }
  return {
    state: "applied",
    assistantID: proposal.assistantID,
    updatedAt: saved.value.updatedAt,
  };
}
