import { slotPattern, toDocument, toDraft } from "./assistantForm.js";
import type { AssistantDocument, Issue, Model } from "./assistantForm.js";

const maxPromptVariables = 50;

const issuePaths: Record<string, string> = { template: "promptTemplate" };

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isCanonicalOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value) {
    return false;
  }
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && loopbackHosts.has(url.hostname))
  );
}

function hasDuplicates(values: string[]): boolean {
  return new Set(values).size !== values.length;
}

function serviceIssues(document: AssistantDocument): Issue[] {
  const issues: Issue[] = [];
  const { template, variables } = document.prompt;
  if (template.replace(slotPattern, "").includes("{{")) {
    issues.push({
      path: "promptTemplate",
      message: "A slot is written {{variableName}}.",
    });
  }
  if (variables.length > maxPromptVariables) {
    issues.push({
      path: "promptTemplate",
      message: `Use ${maxPromptVariables} Prompt Variables or fewer.`,
    });
  }
  if (!document.allowedOrigins.every(isCanonicalOrigin)) {
    issues.push({
      path: "allowedOrigins",
      message:
        "An origin is written exactly as https://host[:port], or http on localhost.",
    });
  }
  if (hasDuplicates(document.allowedOrigins)) {
    issues.push({
      path: "allowedOrigins",
      message: "An origin is listed twice.",
    });
  }
  if (hasDuplicates(document.clientTools.map((tool) => tool.name))) {
    issues.push({
      path: "clientTools",
      message: "A tool name is listed twice.",
    });
  }
  return issues;
}

/*
 * Checks a proposed document with the editor's rules and the service's rules
 * that the editor does not show, on the document as the Console will save
 * it, so a card never offers what the service refuses for these rules.
 */
export function checkedDocument(
  document: AssistantDocument,
  models: Model[],
): { document: AssistantDocument; issues: Issue[] } {
  const checked = toDocument(toDraft(document));
  const issues = Object.entries(checked.errors).map(([path, message]) => ({
    path: issuePaths[path] ?? path,
    message,
  }));
  issues.push(...serviceIssues(checked.document));
  if (!models.some((model) => model.modelID === document.model)) {
    issues.push({
      path: "model",
      message: `The model is not offered. Use one of: ${models.map((model) => model.modelID).join(", ")}.`,
    });
  }
  return { document: checked.document, issues };
}
