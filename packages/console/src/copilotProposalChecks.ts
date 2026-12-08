import { slotPattern, toDocument, toDraft } from "./assistantForm.js";
import type { AssistantDocument, Issue, Model } from "./assistantForm.js";

const maxPromptVariables = 50;

const maxTemplateBytes = 32 * 1024;

const maxParametersBytes = 16 * 1024;

const unsupportedKeywords = new Set([
  "$ref",
  "$dynamicRef",
  "$recursiveRef",
  "$dynamicAnchor",
  "$recursiveAnchor",
  "uniqueItems",
  "contains",
  "patternProperties",
  "unevaluatedProperties",
]);

const schemaMaps = new Set(["properties", "$defs", "definitions"]);

const encoder = new TextEncoder();

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

/*
 * Finds the keywords the service refuses in a JSON Schema. The names under
 * "properties" or "$defs" are the Organization's own names, so the walk does
 * not test them, only the schemas they hold.
 */
function refusedKeywords(schema: unknown): string[] {
  if (Array.isArray(schema)) {
    return schema.flatMap(refusedKeywords);
  }
  if (typeof schema !== "object" || schema === null) {
    return [];
  }
  return Object.entries(schema).flatMap(([key, value]) => {
    if (schemaMaps.has(key) && typeof value === "object" && value !== null) {
      return Object.values(value).flatMap(refusedKeywords);
    }
    if (unsupportedKeywords.has(key)) {
      return [key, ...refusedKeywords(value)];
    }
    return refusedKeywords(value);
  });
}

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
  if (byteLength(template) > maxTemplateBytes) {
    issues.push({
      path: "promptTemplate",
      message: "The template is longer than 32 KB.",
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
  document.clientTools.forEach((tool, index) => {
    const path = `clientTools.${index}.parameters`;
    if (byteLength(JSON.stringify(tool.parameters)) > maxParametersBytes) {
      issues.push({ path, message: "The parameters are longer than 16 KB." });
    }
    const refused = [...new Set(refusedKeywords(tool.parameters))];
    if (refused.length > 0) {
      issues.push({
        path,
        message: `The service does not check ${refused.join(", ")}. Write the schema without it.`,
      });
    }
  });
  if (hasDuplicates(document.clientTools.map((tool) => tool.name))) {
    issues.push({
      path: "clientTools",
      message: "A tool name is listed twice.",
    });
  }
  return issues;
}

/*
 * Checks a proposed document with the editor's rules and with the service's
 * rules that the editor does not show, so a card does not offer what the
 * service refuses for these rules.
 */
export function documentIssues(
  document: AssistantDocument,
  models: Model[],
): Issue[] {
  const checked = toDocument(toDraft(document));
  const issues = Object.entries(checked.errors).map(([path, message]) => ({
    path: issuePaths[path] ?? path,
    message,
  }));
  issues.push(...serviceIssues(document));
  if (!models.some((model) => model.modelID === document.model)) {
    issues.push({
      path: "model",
      message: `The model is not offered. Use one of: ${models.map((model) => model.modelID).join(", ")}.`,
    });
  }
  return issues;
}
