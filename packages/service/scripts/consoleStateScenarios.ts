import { readFileSync } from "node:fs";
import type { AssistantDocument } from "../src/assistantDocument.js";
import { maxFileBytes } from "../src/knowledgeFiles.js";

const catalogue = JSON.parse(
  readFileSync(new URL("../catalogue.json", import.meta.url), "utf8"),
) as {
  models: { modelID: string; default: boolean }[];
};
export const defaultModel =
  catalogue.models.find((model) => model.default)?.modelID ??
  missingDefaultModel();

function missingDefaultModel(): never {
  throw new Error("The catalogue has no default model");
}

export const failedFileName = "to-mark-failed.txt";

const wideParameters = {
  type: "object",
  properties: Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [
      `field${index}`,
      { type: "string", maxLength: 200 },
    ]),
  ),
};

function longText(length: number, seed: string): string {
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length);
}

function clientToolFor(
  index: number,
): AssistantDocument["clientTools"][number] {
  const tool = {
    name: `tool_${index}`,
    description: longText(
      900,
      `Looks up record ${index} in the customer system. `,
    ),
    parameters: { type: "object", properties: {} },
    timeoutSeconds: 1,
  };
  if (index === 0) {
    return { ...tool, parameters: wideParameters, timeoutSeconds: 120 };
  }
  return tool;
}

function draft(overrides: Partial<AssistantDocument>): AssistantDocument {
  return {
    name: "Wisp",
    prompt: {
      template: "You are a helpful assistant. Answer briefly.",
      variables: [],
    },
    model: defaultModel,
    access: "endUser",
    limits: {
      tokensPerEndUserPerDay: 100_000,
      concurrentTurnsPerEndUser: 2,
      imageBytes: 2_097_152,
      imagesPerMessage: 5,
      documentBytes: 10_485_760,
      documentsPerMessage: 5,
    },
    retentionMinutes: 60,
    allowedOrigins: [],
    dictation: false,
    realtimeDictation: false,
    cancelOnDisconnect: false,
    clientTools: [],
    ...overrides,
  };
}

export const assistantScenarios: { label: string; document: AssistantDocument }[] = [
  {
    label: "basic, with dictation",
    document: draft({
      allowedOrigins: ["https://example.com"],
      dictation: true,
    }),
  },
  {
    label: "name at the 100-character limit",
    document: draft({
      name: longText(
        100,
        "Support des équipes de maintenance industrielle du nord ",
      ),
    }),
  },
  {
    label: "non-Latin name and emoji",
    document: draft({ name: "客服助理 — помощник поддержки 🙂 שלום" }),
  },
  {
    label: "minimal, nothing optional",
    document: draft({
      name: "Minimal",
      prompt: { template: "Hi.", variables: [] },
      limits: {
        tokensPerEndUserPerDay: 1,
        concurrentTurnsPerEndUser: 1,
        imageBytes: 1,
        imagesPerMessage: 0,
        documentBytes: 1,
        documentsPerMessage: 0,
      },
      retentionMinutes: 15,
    }),
  },
  {
    label: "maximum limits and retention",
    document: draft({
      name: "Maximum",
      limits: {
        tokensPerEndUserPerDay: 1_000_000_000,
        concurrentTurnsPerEndUser: 100,
        imageBytes: 10 * 1024 * 1024,
        imagesPerMessage: 20,
        documentBytes: 25 * 1024 * 1024,
        documentsPerMessage: 10,
      },
      retentionMinutes: 5_256_000,
      allowedOrigins: Array.from(
        { length: 12 },
        (_, index) => `https://site${index}.example.com`,
      ),
    }),
  },
  {
    label: "twelve client tools, one with wide parameters",
    document: draft({
      name: "Tools",
      clientTools: Array.from({ length: 12 }, (_, index) =>
        clientToolFor(index),
      ),
    }),
  },
  {
    label: "twenty prompt variables",
    document: draft({
      name: "Variables",
      prompt: {
        template: Array.from(
          { length: 20 },
          (_, index) => `Field ${index}: {{field${index}}}.`,
        ).join(" "),
        variables: Array.from({ length: 20 }, (_, index) => `field${index}`),
      },
    }),
  },
  {
    label: "retired model (shows as unknown)",
    document: draft({ name: "Withdrawn model", model: "retired-model-2024" }),
  },
];

export const apiKeyScenarios: {
  name: string;
  assistantScope: "all" | "none" | "first";
}[] = [
  { name: "All Assistants, never used", assistantScope: "all" },
  { name: "No Assistants", assistantScope: "none" },
  {
    name: longText(
      200,
      "Integration key for the regional support center, production traffic ",
    ),
    assistantScope: "all",
  },
  { name: "Scoped to one Assistant", assistantScope: "first" },
];

export const knowledgeScenarios = [
  {
    name: "handbook.md",
    mediaType: "text/markdown",
    content: "# Handbook\n\nOpening hours are on the website.\n",
  },
  {
    name: longText(120, "very-long-file-name-for-the-knowledge-base-"),
    mediaType: "text/plain",
    content: "A single line.",
  },
  {
    name: "faq-fr.html",
    mediaType: "text/html",
    content: "<h1>Questions</h1><p>Réponses courtes.</p>",
  },
  {
    name: "near-limit.txt",
    mediaType: "text/plain",
    content: "x".repeat(maxFileBytes - 1024),
  },
  {
    name: failedFileName,
    mediaType: "text/plain",
    content: "This file is marked failed after upload.",
  },
];
