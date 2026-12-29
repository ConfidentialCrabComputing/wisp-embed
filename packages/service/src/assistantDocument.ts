import { maxDocumentBytesCeiling, maxDocumentsPerMessageCeiling } from "@usewisp/embed-protocol/document";
import { maxImageBytesCeiling, maxImagesPerMessageCeiling } from "@usewisp/embed-protocol/image";
import { jsonObjectSchema } from "@usewisp/embed-protocol/toolResult";
import { z } from "zod";
import type { Catalogue } from "./catalogue.js";
import { isUnique, nameSchema, storedText } from "./fieldSchemas.js";
import { compiles, isJSONSchema, patternBudget, unsupportedSchemaFeatures } from "./jsonSchema.js";
import type { PatternBudget } from "./jsonSchema.js";
import { imagesWithinBudget } from "./imageCheck.js";

const maxTemplateBytes = 32 * 1024;
const variableName = "[a-z][A-Za-z0-9]{0,63}";
export const variableNamePattern = new RegExp(`^${variableName}$`);
const slotPattern = new RegExp(`(?<!\\{)\\{\\{(${variableName})\\}\\}(?!\\})`, "g");
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const hostnamePattern = /^[a-z0-9.-]+$|^\[[0-9a-f:.]+\]$/;
const encoder = new TextEncoder();
const maxParametersBytes = 16 * 1024;
export const minimumRetentionMinutes = 15;

function isCanonicalOrigin(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.origin !== value || !hostnamePattern.test(url.hostname)) {
    return false;
  }
  return url.protocol === "https:" || (url.protocol === "http:" && loopbackHosts.has(url.hostname));
}

const promptSchema = z
  .strictObject({
    template: storedText(maxTemplateBytes).refine((template) => encoder.encode(template).byteLength <= maxTemplateBytes, { message: "The template is longer than 32 KB" }),
    variables: z.array(z.string().regex(variableNamePattern, { message: "A variable name is a camelCase word of at most 64 characters" })).max(50),
  })
  .superRefine((prompt, context) => {
    const slots = [...prompt.template.matchAll(slotPattern)].map((match) => match[1] ?? "");
    const declared = new Set(prompt.variables);
    const issue = (message: string, path: string) => context.addIssue({ code: "custom", message, path: [path] });
    if (!isUnique(prompt.variables)) {
      issue("A variable is declared twice", "variables");
    }
    if (prompt.template.replace(slotPattern, "").includes("{{")) {
      issue("A slot is written {{variableName}}", "template");
    }
    if (slots.some((slot) => !declared.has(slot))) {
      issue("The template uses a variable that is not declared", "template");
    }
    if (prompt.variables.some((variable) => !slots.includes(variable))) {
      issue("A declared variable does not appear in the template", "variables");
    }
  });

function isLongerThanAllowed(parameters: object): boolean {
  return encoder.encode(JSON.stringify(parameters)).byteLength > maxParametersBytes;
}

const parametersSchema = jsonObjectSchema.superRefine((parameters, context) => {
  const issue = (message: string) => context.addIssue({ code: "custom", message });
  if (parameters.type !== "object") {
    issue('The parameters are a JSON Schema whose type is "object"');
  }
  if (isLongerThanAllowed(parameters)) {
    issue("The parameters are longer than 16 KB");
  }
});

function parametersIssue(parameters: Record<string, unknown>, budget: PatternBudget): string | undefined {
  if (!jsonObjectSchema.safeParse(parameters).success || parameters.type !== "object" || isLongerThanAllowed(parameters)) {
    return undefined;
  }
  if (!isJSONSchema(parameters)) {
    return "The parameters are not a valid JSON Schema";
  }
  if (!compiles(parameters, budget)) {
    return `The parameters use what this service does not check: one of ${unsupportedSchemaFeatures.join(", ")}`;
  }
  return undefined;
}

const clientToolSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, { message: "A tool name is 1 to 64 letters, digits, underscores or dashes" }),
  description: storedText(1024),
  parameters: parametersSchema,
  timeoutSeconds: z.int().min(1).max(120).default(30),
});

export type ClientTool = z.output<typeof clientToolSchema>;

const maxAssistantTokens = 1_000_000_000_000;

const limitsSchema = z.strictObject({
  tokensPerEndUserPerDay: z.int().min(1).max(1_000_000_000),
  concurrentTurnsPerEndUser: z.int().min(1).max(100),
  tokensPerDay: z.int().min(1).max(maxAssistantTokens).optional(),
  tokensPerMonth: z.int().min(1).max(maxAssistantTokens).optional(),
  concurrentTurns: z.int().min(1).max(10_000).optional(),
  imageBytes: z
    .int()
    .min(1)
    .max(maxImageBytesCeiling)
    .default(2 * 1024 * 1024),
  imagesPerMessage: z.int().min(0).max(maxImagesPerMessageCeiling).default(5),
  documentBytes: z
    .int()
    .min(1)
    .max(maxDocumentBytesCeiling)
    .default(10 * 1024 * 1024),
  documentsPerMessage: z.int().min(0).max(maxDocumentsPerMessageCeiling).default(5),
});

export type AssistantLimits = z.output<typeof limitsSchema>;

const assistantDocumentSchema = z.strictObject({
  name: nameSchema,
  prompt: promptSchema,
  model: z.string().min(1).optional(),
  limits: limitsSchema,
  retentionMinutes: z.int().min(minimumRetentionMinutes).max(5_256_000),
  allowedOrigins: z
    .array(z.string().refine(isCanonicalOrigin, { message: "An origin is written exactly as https://host[:port], or http on localhost" }))
    .max(50)
    .refine(isUnique, { message: "An origin is listed twice" }),
  dictation: z.boolean(),
  realtimeDictation: z.boolean().default(false),
  cancelOnDisconnect: z.boolean().default(false),
  clientTools: z
    .array(clientToolSchema)
    .max(128)
    .refine((tools) => isUnique(tools.map((tool) => tool.name)), { message: "A tool name is listed twice" })
    .default([]),
});

const realtimeWithoutDictation = "Realtime dictation needs dictation on";

export const storedDocumentSchema = assistantDocumentSchema.required({ model: true }).refine((document) => document.dictation || !document.realtimeDictation, { message: realtimeWithoutDictation, path: ["realtimeDictation"] });

export type AssistantDocument = z.output<typeof storedDocumentSchema>;

export function documentSchemaFor(catalogue: Catalogue, purpose: "create" | "replace") {
  return assistantDocumentSchema
    .superRefine((document, context) => {
      if (document.model === undefined && purpose === "replace") {
        context.addIssue({ code: "custom", message: "The model is required when replacing an Assistant", path: ["model"] });
      }
      if (document.realtimeDictation && !document.dictation) {
        context.addIssue({ code: "custom", message: realtimeWithoutDictation, path: ["realtimeDictation"] });
      }
      if (document.model !== undefined && catalogue.models.length > 0 && !catalogue.find(document.model)) {
        context.addIssue({ code: "custom", message: "The model is not in the catalogue", path: ["model"] });
      }
      const fittingImages = imagesWithinBudget(document.limits.imageBytes);
      if (document.limits.imagesPerMessage > fittingImages) {
        context.addIssue({ code: "custom", message: `With imageBytes ${document.limits.imageBytes}, a message carries at most ${fittingImages} images`, path: ["limits", "imagesPerMessage"] });
      }
      const budget = patternBudget();
      document.clientTools.forEach((tool, index) => {
        const message = parametersIssue(tool.parameters, budget);
        if (message) {
          context.addIssue({ code: "custom", message, path: ["clientTools", index, "parameters"] });
        }
      });
    })
    .transform((document): AssistantDocument => ({ ...document, model: document.model ?? catalogue.defaultModelID }));
}
