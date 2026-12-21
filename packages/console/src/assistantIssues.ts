import type { FieldErrors, Issue } from "./assistantForm.js";

const draftFields: Record<string, string> = {
  name: "name",
  "prompt.template": "template",
  "prompt.variables": "template",
  prompt: "template",
  model: "model",
  "limits.tokensPerEndUserPerDay": "tokensPerEndUserPerDay",
  "limits.concurrentTurnsPerEndUser": "concurrentTurnsPerEndUser",
  "limits.tokensPerDay": "tokensPerDay",
  "limits.tokensPerMonth": "tokensPerMonth",
  "limits.concurrentTurns": "concurrentTurns",
  "limits.imageBytes": "imageBytes",
  "limits.imagesPerMessage": "imagesPerMessage",
  "limits.documentBytes": "documentBytes",
  "limits.documentsPerMessage": "documentsPerMessage",
  "limits.attachmentBytesPerDay": "attachmentBytesPerDay",
  "limits.concurrentDocumentReads": "concurrentDocumentReads",
  "limits.dictationSecondsPerDay": "dictationSecondsPerDay",
  retentionMinutes: "retentionMinutes",
  dictation: "dictation",
  realtimeDictation: "realtimeDictation",
  cancelOnDisconnect: "cancelOnDisconnect",
  access: "access",
  publicAccess: "access",
};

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
