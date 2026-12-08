import { toDocument, toDraft } from "./assistantForm.js";
import type { AssistantDocument, Issue, Model } from "./assistantForm.js";

const editorPaths: Record<string, string> = { template: "promptTemplate" };

const servicePaths: Record<string, string> = {
  "prompt.template": "promptTemplate",
  "prompt.variables": "promptTemplate",
};

export function documentIssues(
  document: AssistantDocument,
  models: Model[],
): Issue[] {
  const { errors } = toDocument(toDraft(document));
  const issues = Object.entries(errors).map(([path, message]) => ({
    path: editorPaths[path] ?? path,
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

export function toolIssues(issues: Issue[]): Issue[] {
  return issues.map((issue) => ({
    path: servicePaths[issue.path] ?? issue.path.replace(/^limits\./, ""),
    message: issue.message,
  }));
}
