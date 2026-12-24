export type AccessMode = "endUser" | "browserKey" | "noBackend";

export interface ClientTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  timeoutSeconds: number;
}

export interface AssistantDocument {
  name: string;
  prompt: { template: string; variables: string[] };
  model: string;
  clientTools: ClientTool[];
  limits: {
    tokensPerEndUserPerDay: number;
    concurrentTurnsPerEndUser: number;
    tokensPerDay?: number;
    tokensPerMonth?: number;
    concurrentTurns?: number;
    imageBytes: number;
    imagesPerMessage: number;
    documentBytes?: number;
    documentsPerMessage?: number;
    attachmentBytesPerDay?: number;
    concurrentDocumentReads?: number;
    dictationSecondsPerDay?: number;
  };
  retentionMinutes: number;
  allowedOrigins: string[];
  dictation: boolean;
  realtimeDictation?: boolean;
  cancelOnDisconnect?: boolean;
  access?: AccessMode;
  publicAccess?: boolean;
}

export interface Assistant {
  assistantID: string;
  createdAt: string;
  updatedAt: string;
  document: AssistantDocument;
  modelWithdrawal: { previousModelID: string; movedAt: string } | null;
}

export interface Model {
  modelID: string;
  label: string;
  default: boolean;
  price: {
    usdPerMillionInputTokens: number;
    usdPerMillionCachedInputTokens: number;
    usdPerMillionOutputTokens: number;
  };
  regions: { providerID: string; region: string }[];
  outputTokens?: number;
}

export interface Issue {
  path: string;
  message: string;
}

export interface ToolDraft {
  name: string;
  description: string;
  parameters: string;
  timeoutSeconds: string;
}

export interface Draft {
  name: string;
  template: string;
  model: string;
  clientTools: ToolDraft[];
  tokensPerEndUserPerDay: string;
  concurrentTurnsPerEndUser: string;
  tokensPerDay: string;
  tokensPerMonth: string;
  concurrentTurns: string;
  imageBytes: string;
  imagesPerMessage: string;
  documentBytes: string;
  documentsPerMessage: string;
  attachmentBytesPerDay: string;
  concurrentDocumentReads: string;
  dictationSecondsPerDay: string;
  retentionMinutes: string;
  allowedOrigins: string;
  dictation: boolean;
  realtimeDictation: boolean;
  cancelOnDisconnect: boolean;
  access: AccessMode;
}

export type FieldErrors = Record<string, string>;

export const minimumRetentionMinutes = 15;
export const minimumToolTimeoutSeconds = 1;
export const maximumToolTimeoutSeconds = 120;
const defaultDocumentBytes = 10 * 1024 * 1024;
const defaultDocumentsPerMessage = 5;
const defaultImagesPerMessage = 5;
export const maximumAssistantTokens = 1_000_000_000_000;
export const maximumAssistantTurns = 10_000;
export const maximumAttachmentBytesPerDay = 10 * 1024 * 1024 * 1024;
export const maximumConcurrentDocumentReads = 5;
export const maximumDictationSecondsPerDay = 86_400;

const slotPattern = /(?<!\{)\{\{([a-z][A-Za-z0-9]{0,63})\}\}(?!\})/g;

export function promptVariables(template: string): string[] {
  return [
    ...new Set(
      [...template.matchAll(slotPattern)].map((match) => match[1] ?? ""),
    ),
  ];
}

export function emptyDraft(model: string): Draft {
  return {
    name: "",
    template: "",
    model,
    clientTools: [],
    tokensPerEndUserPerDay: "100000",
    concurrentTurnsPerEndUser: "2",
    tokensPerDay: "",
    tokensPerMonth: "",
    concurrentTurns: "",
    imageBytes: String(2 * 1024 * 1024),
    imagesPerMessage: String(defaultImagesPerMessage),
    documentBytes: String(defaultDocumentBytes),
    documentsPerMessage: String(defaultDocumentsPerMessage),
    attachmentBytesPerDay: "",
    concurrentDocumentReads: "",
    dictationSecondsPerDay: "",
    retentionMinutes: "60",
    allowedOrigins: "",
    dictation: false,
    realtimeDictation: false,
    cancelOnDisconnect: false,
    access: "endUser",
  };
}

/*
 * Sets the access mode of an Assistant being created. Without a backend,
 * images and documents start at 0, so the attachment budget turns on only
 * the counts the Member then sets; with a backend, they start at the
 * defaults.
 */
export function withAccess(draft: Draft, access: AccessMode): Draft {
  if (access === "noBackend") {
    return { ...draft, access, imagesPerMessage: "0", documentsPerMessage: "0" };
  }
  return { ...draft, access, imagesPerMessage: String(defaultImagesPerMessage), documentsPerMessage: String(defaultDocumentsPerMessage) };
}

export function emptyTool(): ToolDraft {
  return {
    name: "",
    description: "",
    parameters: '{\n  "type": "object",\n  "properties": {}\n}',
    timeoutSeconds: "30",
  };
}

function optionalText(value: number | undefined): string {
  if (value === undefined) {
    return "";
  }
  return String(value);
}

export function toolDraft(tool: ClientTool): ToolDraft {
  return {
    name: tool.name,
    description: tool.description,
    parameters: JSON.stringify(tool.parameters, null, 2),
    timeoutSeconds: String(tool.timeoutSeconds),
  };
}

export function toDraft(document: AssistantDocument): Draft {
  return {
    name: document.name,
    template: document.prompt.template,
    model: document.model,
    clientTools: document.clientTools.map(toolDraft),
    tokensPerEndUserPerDay: String(document.limits.tokensPerEndUserPerDay),
    concurrentTurnsPerEndUser: String(
      document.limits.concurrentTurnsPerEndUser,
    ),
    tokensPerDay: optionalText(document.limits.tokensPerDay),
    tokensPerMonth: optionalText(document.limits.tokensPerMonth),
    concurrentTurns: optionalText(document.limits.concurrentTurns),
    imageBytes: String(document.limits.imageBytes),
    imagesPerMessage: String(document.limits.imagesPerMessage),
    documentBytes: String(document.limits.documentBytes ?? defaultDocumentBytes),
    documentsPerMessage: String(
      document.limits.documentsPerMessage ?? defaultDocumentsPerMessage,
    ),
    attachmentBytesPerDay: optionalText(document.limits.attachmentBytesPerDay),
    concurrentDocumentReads: optionalText(document.limits.concurrentDocumentReads),
    dictationSecondsPerDay: optionalText(document.limits.dictationSecondsPerDay),
    retentionMinutes: String(document.retentionMinutes),
    allowedOrigins: document.allowedOrigins.join("\n"),
    dictation: document.dictation,
    realtimeDictation: document.realtimeDictation ?? false,
    cancelOnDisconnect: document.cancelOnDisconnect ?? false,
    access: document.access ?? "endUser",
  };
}

const tokenCount = new Intl.NumberFormat("en");

/** What to say when the value of a field that is shown in days, minutes or MB is not usable. */
const quantityProblems: Record<string, string> = {
  imageBytes: "Enter a size.",
  documentBytes: "Enter a size.",
  attachmentBytesPerDay: "Enter a size, 10,240 GB at most.",
  dictationSecondsPerDay: "Enter a time, 24 hours at most.",
  retentionMinutes: "Keep them for 15 minutes or more.",
};

function integer(
  value: string,
  field: string,
  errors: FieldErrors,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  const parsed = Number(value);
  if (
    value.trim() === "" ||
    !Number.isInteger(parsed) ||
    parsed < minimum ||
    parsed > maximum
  ) {
    let range = `${minimum} or more`;
    if (maximum !== Number.MAX_SAFE_INTEGER) {
      range = `${minimum} to ${tokenCount.format(maximum)}`;
    }
    errors[field] = quantityProblems[field] ?? `Enter a whole number, ${range}.`;
  }
  return parsed;
}

/*
 * Warns about a token cap that one Turn's hold always passes: the hold is
 * the model's output budget plus the request, so a cap at or below that
 * budget refuses every Turn. Nothing to say without a valid cap or a known
 * budget.
 */
export function capWarning(value: string, outputTokens: number | undefined): string | undefined {
  const cap = Number(value);
  if (outputTokens === undefined || value.trim() === "" || !Number.isInteger(cap) || cap < 1 || cap > outputTokens) {
    return undefined;
  }
  return `Too low: this model sets aside more than ${tokenCount.format(outputTokens)} tokens for each answer, so every message would be refused.`;
}

function optionalInteger(
  value: string,
  field: string,
  errors: FieldErrors,
  maximum: number,
): number | undefined {
  if (value.trim() === "") {
    return undefined;
  }
  return integer(value, field, errors, 1, maximum);
}

function parameters(
  text: string,
  field: string,
  errors: FieldErrors,
): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    errors[field] = "The parameters are not valid JSON.";
    return {};
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    (parsed as Record<string, unknown>).type !== "object"
  ) {
    errors[field] = 'The parameters are a JSON Schema whose type is "object".';
    return {};
  }
  return parsed as Record<string, unknown>;
}

const maximumNameLength = 100;

/*
 * Applies the rules of an Assistant without a backend, which has no backend
 * to fill Prompt Variables or vouch for uploads and dictation: it needs the
 * three Assistant budgets and an allowed origin. It keeps dictation off until
 * the daily allowance of dictation seconds is set, images and documents off
 * until the daily attachment budget is set, and then needs the cap on
 * concurrent reads to take documents.
 */
function applyNoBackend(document: AssistantDocument, errors: FieldErrors): void {
  for (const cap of ["tokensPerDay", "tokensPerMonth", "concurrentTurns"] as const) {
    if (document.limits[cap] === undefined) {
      errors[cap] ??= "Set this limit. Nobody signs in, so it is what caps your spending.";
    }
  }
  if (document.allowedOrigins.length === 0) {
    errors.allowedOrigins ??= "Add at least one address.";
  }
  if (document.prompt.variables.length > 0) {
    const named = document.prompt.variables.map((name) => `{{${name}}}`).join(", ");
    errors.template ??= `Visitors do not sign in, so nothing fills ${named}. Remove it.`;
  }
  if (document.limits.dictationSecondsPerDay === undefined) {
    document.dictation = false;
    delete document.realtimeDictation;
  }
  if (document.limits.attachmentBytesPerDay === undefined) {
    document.limits.imagesPerMessage = 0;
    document.limits.documentsPerMessage = 0;
    delete errors.imagesPerMessage;
    delete errors.documentsPerMessage;
  }
  if ((document.limits.documentsPerMessage ?? 0) > 0 && document.limits.concurrentDocumentReads === undefined) {
    errors.concurrentDocumentReads ??= "Set this limit to accept documents.";
  }
}

export function creation(document: AssistantDocument): AssistantDocument {
  if (document.access === "noBackend") {
    return { ...document, publicAccess: false };
  }
  return document;
}

export function toDocument(draft: Draft): {
  document: AssistantDocument;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  if (draft.name.trim() === "") {
    errors.name = "Enter a name.";
  } else if (draft.name.trim().length > maximumNameLength) {
    errors.name = "Use 100 characters or fewer.";
  }
  if (draft.model === "") {
    errors.model = "Choose a model.";
  }
  if (draft.template.trim() === "") {
    errors.template = "Write the instructions.";
  }
  const clientTools = draft.clientTools.map((tool, index) => {
    if (tool.name.trim() === "") {
      errors[`clientTools.${index}.name`] = "Enter a tool name.";
    }
    if (tool.description.trim() === "") {
      errors[`clientTools.${index}.description`] = "Enter a description.";
    }
    return {
      name: tool.name.trim(),
      description: tool.description,
      parameters: parameters(
        tool.parameters,
        `clientTools.${index}.parameters`,
        errors,
      ),
      timeoutSeconds: integer(
        tool.timeoutSeconds,
        `clientTools.${index}.timeoutSeconds`,
        errors,
        minimumToolTimeoutSeconds,
        maximumToolTimeoutSeconds,
      ),
    };
  });
  const document: AssistantDocument = {
    name: draft.name.trim(),
    prompt: {
      template: draft.template,
      variables: promptVariables(draft.template),
    },
    model: draft.model,
    clientTools,
    limits: {
      tokensPerEndUserPerDay: integer(
        draft.tokensPerEndUserPerDay,
        "tokensPerEndUserPerDay",
        errors,
        1,
      ),
      concurrentTurnsPerEndUser: integer(
        draft.concurrentTurnsPerEndUser,
        "concurrentTurnsPerEndUser",
        errors,
        1,
        100,
      ),
      imageBytes: integer(draft.imageBytes, "imageBytes", errors, 1),
      imagesPerMessage: integer(
        draft.imagesPerMessage,
        "imagesPerMessage",
        errors,
        0,
      ),
      documentBytes: integer(draft.documentBytes, "documentBytes", errors, 1),
      documentsPerMessage: integer(
        draft.documentsPerMessage,
        "documentsPerMessage",
        errors,
        0,
      ),
    },
    retentionMinutes: integer(
      draft.retentionMinutes,
      "retentionMinutes",
      errors,
      minimumRetentionMinutes,
    ),
    allowedOrigins: draft.allowedOrigins
      .split("\n")
      .map((origin) => origin.trim())
      .filter(Boolean),
    dictation: draft.dictation,
  };
  const caps = {
    tokensPerDay: optionalInteger(
      draft.tokensPerDay,
      "tokensPerDay",
      errors,
      maximumAssistantTokens,
    ),
    tokensPerMonth: optionalInteger(
      draft.tokensPerMonth,
      "tokensPerMonth",
      errors,
      maximumAssistantTokens,
    ),
    attachmentBytesPerDay: optionalInteger(
      draft.attachmentBytesPerDay,
      "attachmentBytesPerDay",
      errors,
      maximumAttachmentBytesPerDay,
    ),
    concurrentDocumentReads: optionalInteger(
      draft.concurrentDocumentReads,
      "concurrentDocumentReads",
      errors,
      maximumConcurrentDocumentReads,
    ),
    dictationSecondsPerDay: optionalInteger(
      draft.dictationSecondsPerDay,
      "dictationSecondsPerDay",
      errors,
      maximumDictationSecondsPerDay,
    ),
    concurrentTurns: optionalInteger(
      draft.concurrentTurns,
      "concurrentTurns",
      errors,
      maximumAssistantTurns,
    ),
  };
  for (const [name, value] of Object.entries(caps)) {
    if (value !== undefined) {
      document.limits[name as keyof typeof caps] = value;
    }
  }
  if (draft.dictation && draft.realtimeDictation) {
    document.realtimeDictation = true;
  }
  if (draft.cancelOnDisconnect) {
    document.cancelOnDisconnect = true;
  }
  if (draft.access === "browserKey") {
    document.access = "browserKey";
  }
  if (draft.access === "noBackend") {
    document.access = "noBackend";
    applyNoBackend(document, errors);
  }
  if (document.limits.documentBytes === defaultDocumentBytes) {
    delete document.limits.documentBytes;
  }
  if (document.limits.documentsPerMessage === defaultDocumentsPerMessage) {
    delete document.limits.documentsPerMessage;
  }
  return { document, errors };
}
