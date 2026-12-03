export const navigateTool = "navigate";
export const listAssistantsTool = "listAssistants";
export const openAssistantTool = "openAssistant";
export const readUsageTool = "readUsage";
export const listAPIKeysTool = "listAPIKeys";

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
      "Opens one Assistant in the editor of the Console. Use an assistantID exactly as listAssistants returns it.",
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
      'Reads the token usage of this month. Returns {"month", "monthlyTokenLimit", "usedTokens", "remainingTokens", "assistants": [{"name", "inputTokens", "outputTokens"}]}.',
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
];
