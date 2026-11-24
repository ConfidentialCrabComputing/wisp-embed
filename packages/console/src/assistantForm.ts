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
    imageBytes: number;
    imagesPerMessage: number;
  };
  retentionMinutes: number;
  allowedOrigins: string[];
  dictation: boolean;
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
  imageBytes: string;
  imagesPerMessage: string;
  retentionMinutes: string;
  allowedOrigins: string;
  dictation: boolean;
}

export type FieldErrors = Record<string, string>;

export const minimumRetentionMinutes = 15;
export const minimumToolTimeoutSeconds = 1;
export const maximumToolTimeoutSeconds = 120;

const slotPattern = /(?<!\{)\{\{([a-z][A-Za-z0-9]{0,63})\}\}(?!\})/g;

const draftFields: Record<string, string> = {
  name: "name",
  "prompt.template": "template",
  "prompt.variables": "template",
  prompt: "template",
  model: "model",
  "limits.tokensPerEndUserPerDay": "tokensPerEndUserPerDay",
  "limits.concurrentTurnsPerEndUser": "concurrentTurnsPerEndUser",
  "limits.imageBytes": "imageBytes",
  "limits.imagesPerMessage": "imagesPerMessage",
  retentionMinutes: "retentionMinutes",
  dictation: "dictation",
};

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
    imageBytes: String(2 * 1024 * 1024),
    imagesPerMessage: "5",
    retentionMinutes: "60",
    allowedOrigins: "",
    dictation: false,
  };
}

export function emptyTool(): ToolDraft {
  return {
    name: "",
    description: "",
    parameters: '{\n  "type": "object",\n  "properties": {}\n}',
    timeoutSeconds: "30",
  };
}

export function toDraft(document: AssistantDocument): Draft {
  return {
    name: document.name,
    template: document.prompt.template,
    model: document.model,
    clientTools: document.clientTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: JSON.stringify(tool.parameters, null, 2),
      timeoutSeconds: String(tool.timeoutSeconds),
    })),
    tokensPerEndUserPerDay: String(document.limits.tokensPerEndUserPerDay),
    concurrentTurnsPerEndUser: String(
      document.limits.concurrentTurnsPerEndUser,
    ),
    imageBytes: String(document.limits.imageBytes),
    imagesPerMessage: String(document.limits.imagesPerMessage),
    retentionMinutes: String(document.retentionMinutes),
    allowedOrigins: document.allowedOrigins.join("\n"),
    dictation: document.dictation,
  };
}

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
      range = `${minimum} to ${maximum}`;
    }
    errors[field] = `Enter a whole number, ${range}.`;
  }
  return parsed;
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

export function toDocument(draft: Draft): {
  document: AssistantDocument;
  errors: FieldErrors;
} {
  const errors: FieldErrors = {};
  if (draft.name.trim() === "") {
    errors.name = "Enter a name.";
  }
  if (draft.model === "") {
    errors.model = "Choose a model.";
  }
  const clientTools = draft.clientTools.map((tool, index) => ({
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
  }));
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
  return { document, errors };
}

export function fieldOf(path: string): string {
  const mapped = draftFields[path];
  if (mapped) {
    return mapped;
  }
  const tool =
    /^clientTools\.(\d+)\.(name|description|parameters|timeoutSeconds)/.exec(
      path,
    );
  if (tool) {
    return `clientTools.${tool[1]}.${tool[2]}`;
  }
  if (path.startsWith("allowedOrigins")) {
    return "allowedOrigins";
  }
  if (path.startsWith("clientTools")) {
    return "clientTools";
  }
  return "form";
}

export function issueErrors(issues: Issue[]): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const field = fieldOf(issue.path);
    errors[field] ??= issue.message;
  }
  return errors;
}
