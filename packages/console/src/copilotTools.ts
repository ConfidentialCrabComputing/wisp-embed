import { realtimeLanguages } from "@usewisp/embed-protocol/realtimeDictation";
import {
  maxDocumentBytesCeiling,
  maxDocumentsPerMessageCeiling,
} from "@usewisp/embed-protocol/document";
import {
  maxImageBytesCeiling,
  maxImagesPerMessageCeiling,
} from "@usewisp/embed-protocol/image";
import {
  maximumAssistantTokens,
  maximumAssistantTurns,
  maximumAttachmentBytesPerDay,
  maximumConcurrentDocumentReads,
  maximumDictationSecondsPerDay,
} from "./assistantForm.js";

export const navigateTool = "navigate";
export const listAssistantsTool = "listAssistants";
export const openAssistantTool = "openAssistant";
export const readUsageTool = "readUsage";
export const listAPIKeysTool = "listAPIKeys";
export const proposeAssistantTool = "proposeAssistant";
export const proposeAssistantChangesTool = "proposeAssistantChanges";
export const suggestFollowUpsTool = "suggestFollowUps";

export const copilotPages = [
  "assistants",
  "apiKeys",
  "usage",
  "members",
] as const;

export type CopilotPage = (typeof copilotPages)[number];

const noArguments = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

const count = (minimum: number, maximum: number) => ({
  type: "integer",
  minimum,
  maximum,
});

const cap = (maximum: number, description: string) => ({
  type: ["integer", "null"],
  minimum: 1,
  maximum,
  description: `${description} null removes the cap.`,
});

const assistantFields = {
  name: { type: "string", minLength: 1, maxLength: 100 },
  promptTemplate: {
    type: "string",
    minLength: 1,
    description:
      "The whole prompt. {{variableName}} marks a Prompt Variable that the Organization's backend fills.",
  },
  model: {
    type: "string",
    minLength: 1,
    description: "A modelID of the catalogue.",
  },
  clientTools: {
    type: "array",
    maxItems: 128,
    description:
      "The whole list of Client Tools: it replaces the list the Assistant has.",
    items: {
      type: "object",
      properties: {
        name: { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" },
        description: { type: "string", minLength: 1, maxLength: 1024 },
        parameters: {
          type: "object",
          description: 'A JSON Schema whose "type" is "object".',
        },
        timeoutSeconds: { type: "integer", minimum: 1, maximum: 120 },
      },
      required: ["name", "description", "parameters"],
      additionalProperties: false,
    },
  },
  tokensPerEndUserPerDay: count(1, 1_000_000_000),
  concurrentTurnsPerEndUser: count(1, 100),
  imageBytes: count(1, maxImageBytesCeiling),
  imagesPerMessage: count(0, maxImagesPerMessageCeiling),
  documentBytes: count(1, maxDocumentBytesCeiling),
  documentsPerMessage: count(0, maxDocumentsPerMessageCeiling),
  tokensPerDay: cap(
    maximumAssistantTokens,
    "The tokens the whole Assistant may use each UTC day, all End Users together.",
  ),
  tokensPerMonth: cap(
    maximumAssistantTokens,
    "The tokens the whole Assistant may use each UTC month, all End Users together.",
  ),
  concurrentTurns: cap(
    maximumAssistantTurns,
    "The Turns that may run at once on the whole Assistant.",
  ),
  attachmentBytesPerDay: cap(
    maximumAttachmentBytesPerDay,
    "The bytes of documents and images the whole Assistant may take each UTC day, all End Users together. An Assistant without a backend takes no attachment without it.",
  ),
  concurrentDocumentReads: cap(
    maximumConcurrentDocumentReads,
    "The PDF and Office documents the whole Assistant may read at once, running or waiting. An Assistant without a backend takes no document without it.",
  ),
  dictationSecondsPerDay: cap(
    maximumDictationSecondsPerDay,
    "The seconds of audio the whole Assistant may transcribe each UTC day, clips and realtime together, all End Users together. An Assistant without a backend takes no dictation without it.",
  ),
  retentionMinutes: count(15, 5_256_000),
  allowedOrigins: {
    type: "array",
    maxItems: 50,
    items: { type: "string" },
    description:
      "The whole list of origins, each written https://host[:port], or http on localhost.",
  },
  dictation: { type: "boolean" },
  realtimeDictation: {
    type: "boolean",
    description: `Shows the text while the End User speaks, only in the measured languages: ${realtimeLanguages.join(", ")}. It needs dictation on: turning dictation off turns it off, and turning it on for an Assistant whose dictation stays off is refused.`,
  },
  cancelOnDisconnect: {
    type: "boolean",
    description:
      "Stops a reply 5 seconds after the End User's page stops following it (the page closes, reloads or leaves the Conversation), unless the page picks it up again within that time. Off keeps the reply running so the page can recover it.",
  },
};

const proposalResult =
  'Saves nothing: the Console shows the proposal to the Member, who accepts or refuses it. Returns {"state": "waitingForMember", "proposalID"}, or {"state": "invalid", "issues"} to fix first. A Contextual Update tells you the Member\'s answer.';

export const copilotToolDefinitions = [
  {
    name: navigateTool,
    description:
      'Opens one page of the Console for the Member. "assistants": the list and editor of Assistants. "apiKeys": the API keys. "usage": the token usage of this month. "members": the Members and invitations.',
    parameters: {
      type: "object",
      properties: {
        page: { type: "string", enum: [...copilotPages] },
      },
      required: ["page"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: listAssistantsTool,
    description:
      'Reads the Assistants of the Organization. Returns {"assistants": [{"assistantID", "name", "model"}]}. Call it before any answer about Assistants, and before openAssistant.',
    parameters: noArguments,
    timeoutSeconds: 15,
  },
  {
    name: openAssistantTool,
    description:
      "Opens one Assistant in the editor of the Console and returns all its fields, with the names that proposeAssistantChanges takes. Use an assistantID exactly as listAssistants returns it.",
    parameters: {
      type: "object",
      properties: {
        assistantID: { type: "string", minLength: 1, maxLength: 200 },
      },
      required: ["assistantID"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: readUsageTool,
    description:
      'Reads the token usage of this month. Returns {"month", "monthlyTokenLimit", "usedTokens", "remainingTokens", "assistants": [{"name", "inputTokens", "outputTokens"}], "assistantBudgets": [{"name", "day", "month", "concurrentTurns", "organizationBindsFirst"}], "unavailableAssistantBudgets": ["name"]}. A budget is set only on an Assistant that caps its tokens or Turns; "organizationBindsFirst" is true when the Organization has no more tokens left this month than the Assistant\'s tightest token cap. "unavailableAssistantBudgets" names the Assistants whose caps could not be read.',
    parameters: noArguments,
    timeoutSeconds: 15,
  },
  {
    name: listAPIKeysTool,
    description:
      'Reads the API keys of the Organization, never their secret. Returns {"keys": [{"name", "scope", "createdAt", "lastUsedAt", "state", "pendingUntil"}]}. "scope" is "all Assistants" or the number of Assistants the key reaches. "state" is "active", or "pending" for a key that waits for approval and authenticates nothing; "pendingUntil" is the expiry of a pending key, and null for an active key.',
    parameters: noArguments,
    timeoutSeconds: 15,
  },
  {
    name: proposeAssistantTool,
    description: `Proposes a new Assistant. Fields you leave out take the Console's defaults. ${proposalResult}`,
    parameters: {
      type: "object",
      properties: assistantFields,
      required: ["name", "promptTemplate"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: proposeAssistantChangesTool,
    description: `Proposes changes to one Assistant. Give its assistantID exactly as listAssistants returns it, and only the fields to change. ${proposalResult}`,
    parameters: {
      type: "object",
      properties: {
        assistantID: { type: "string", minLength: 1, maxLength: 200 },
        ...assistantFields,
      },
      required: ["assistantID"],
      minProperties: 2,
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: suggestFollowUpsTool,
    description:
      'Shows the Member buttons with the next questions they can ask you. Each button sends its text as the Member\'s message. Returns {"shown"}. Write nothing after it.',
    parameters: {
      type: "object",
      properties: {
        suggestions: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: { type: "string", minLength: 1, maxLength: 80 },
        },
      },
      required: ["suggestions"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
];
