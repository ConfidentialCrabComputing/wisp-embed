import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import type { Route } from "./consoleRoutes.js";
import {
  copilotPages,
  listAPIKeysTool,
  listAssistantsTool,
  navigateTool,
  openAssistantTool,
  readUsageTool,
} from "./copilotTools.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";

export interface CopilotHandlersProps {
  api: () => ManagementAPI;
  navigate: (route: Route) => void;
}

function valueOf<T>(outcome: Outcome<T>, what: string): T {
  if (outcome.kind !== "ok") {
    throw new Error(`The ${what} could not be read.`);
  }
  return outcome.value;
}

function keyScope(assistantIDs: string[] | null): string {
  if (assistantIDs === null) {
    return "all Assistants";
  }
  if (assistantIDs.length === 1) {
    return "1 Assistant";
  }
  return `${assistantIDs.length} Assistants`;
}

export function CopilotHandlers({ api, navigate }: CopilotHandlersProps) {
  useConversationClientTool(navigateTool, (args) => {
    const page = copilotPages.find((candidate) => candidate === args.page);
    if (!page) {
      throw new Error(`The Console has no page "${String(args.page)}".`);
    }
    navigate({ view: page });
    return { opened: page };
  });
  useConversationClientTool(listAssistantsTool, async () => {
    const assistants = valueOf(await api().listAssistants(), "Assistants");
    return {
      assistants: assistants.map((assistant) => ({
        assistantID: assistant.assistantID,
        name: assistant.document.name,
        model: assistant.document.model,
      })),
    };
  });
  useConversationClientTool(openAssistantTool, async (args) => {
    const assistantID = String(args.assistantID);
    const assistant = valueOf(
      await api().readAssistant(assistantID),
      "Assistant",
    );
    navigate({ view: "knowledgeBase", assistantID });
    return { opened: assistant.document.name };
  });
  useConversationClientTool(readUsageTool, async () => {
    const [usage, assistants] = await Promise.all([
      api().readUsage(),
      api().listAssistants(),
    ]);
    const read = valueOf(usage, "usage");
    const names = new Map(
      valueOf(assistants, "Assistants").map((assistant) => [
        assistant.assistantID,
        assistant.document.name,
      ]),
    );
    return {
      month: read.month,
      ...read.organization,
      assistants: read.assistants.map((entry) => ({
        name: names.get(entry.assistantID) ?? "Deleted Assistant",
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
      })),
    };
  });
  useConversationClientTool(listAPIKeysTool, async () => {
    const keys = valueOf(await api().listAPIKeys(), "API keys");
    return {
      keys: keys.map((key) => ({
        name: key.name,
        scope: keyScope(key.assistantIDs),
        createdAt: key.createdAt,
        lastUsedAt: key.lastUsedAt,
        state: key.state,
        pendingUntil: key.pendingUntil,
      })),
    };
  });
  return null;
}
