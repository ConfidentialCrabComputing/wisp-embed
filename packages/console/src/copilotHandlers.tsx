import { useEffect } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import type { AssistantDocument, Model } from "./assistantForm.js";
import type { Route } from "./consoleRoutes.js";
import { documentIssues, toolIssues } from "./copilotProposalChecks.js";
import {
  changedFields,
  newDocument,
  proposedDocument,
} from "./copilotProposals.js";
import type { Proposal } from "./copilotProposals.js";
import {
  copilotPages,
  listAPIKeysTool,
  listAssistantsTool,
  navigateTool,
  openAssistantTool,
  proposeAssistantChangesTool,
  proposeAssistantTool,
  readUsageTool,
  suggestFollowUpsTool,
} from "./copilotTools.js";
import type { ManagementAPI, Outcome } from "./managementAPI.js";
import { useHasUnsavedEdits } from "./unsavedEdits.js";

export interface CopilotHandlersProps {
  api: () => ManagementAPI;
  navigate: (route: Route) => void;
  propose: (proposal: Proposal) => void;
  readVersions: Map<string, string>;
}

type Offer = Omit<Proposal, "proposalID" | "state" | "changes">;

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

function proposalFieldsOf(document: AssistantDocument) {
  return {
    name: document.name,
    promptTemplate: document.prompt.template,
    model: document.model,
    clientTools: document.clientTools,
    ...document.limits,
    retentionMinutes: document.retentionMinutes,
    allowedOrigins: document.allowedOrigins,
    dictation: document.dictation,
    realtimeDictation: document.realtimeDictation ?? false,
    cancelOnDisconnect: document.cancelOnDisconnect ?? false,
  };
}

function defaultModelOf(models: Model[]): string {
  return (
    models.find((model) => model.default)?.modelID ?? models[0]?.modelID ?? ""
  );
}

export function CopilotHandlers({
  api,
  navigate,
  propose,
  readVersions,
}: CopilotHandlersProps) {
  const { conversationID } = useConversation();
  const hasUnsavedEdits = useHasUnsavedEdits();
  useEffect(() => {
    readVersions.clear();
  }, [conversationID, readVersions]);
  async function offer(proposal: Offer, models: Model[]) {
    const issues = documentIssues(proposal.after, models);
    if (issues.length > 0) {
      return { state: "invalid", issues };
    }
    const checked = await api().checkAssistant(proposal.after);
    if (checked.kind === "invalid") {
      return { state: "invalid", issues: toolIssues(checked.issues) };
    }
    if (checked.kind !== "ok") {
      throw new Error("The service could not check the proposal.");
    }
    const changes = changedFields(proposal.before, proposal.after, models);
    if (changes.length === 0) {
      return {
        state: "invalid",
        issues: [{ path: "", message: "The proposal changes nothing." }],
      };
    }
    const proposalID = crypto.randomUUID();
    propose({ ...proposal, changes, proposalID, state: "waiting" });
    return { state: "waitingForMember", proposalID };
  }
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
    readVersions.set(assistantID, assistant.updatedAt);
    const fields = { assistantID, ...proposalFieldsOf(assistant.document) };
    if (hasUnsavedEdits()) {
      return {
        opened: false,
        note: "The Member has unsaved changes in the editor, so the page did not change.",
        assistant: fields,
      };
    }
    navigate({ view: "knowledgeBase", assistantID });
    return { opened: assistant.document.name, assistant: fields };
  });
  useConversationClientTool(readUsageTool, async () => {
    const [usage, assistants] = await Promise.all([
      api().readUsage(),
      api().listAssistants(),
    ]);
    const read = valueOf(usage, "usage");
    const nameOf = (assistantID: string) => {
      if (assistants.kind !== "ok") {
        return `Assistant ${assistantID} (name not loaded)`;
      }
      return (
        assistants.value.find(
          (assistant) => assistant.assistantID === assistantID,
        )?.document.name ?? "Deleted Assistant"
      );
    };
    return {
      month: read.month,
      ...read.organization,
      assistants: read.assistants.map((entry) => ({
        name: nameOf(entry.assistantID),
        inputTokens: entry.inputTokens,
        outputTokens: entry.outputTokens,
      })),
      assistantBudgets: (read.assistantBudgets ?? []).map(
        ({ assistantID, ...budget }) => ({
          name: nameOf(assistantID),
          ...budget,
        }),
      ),
      unavailableAssistantBudgets: (
        read.unavailableAssistantBudgets ?? []
      ).map(nameOf),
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
  useConversationClientTool(suggestFollowUpsTool, () => ({ shown: true }));
  useConversationClientTool(proposeAssistantTool, async (args) => {
    const models = valueOf(await api().listModels(), "models");
    return offer(
      {
        assistantID: undefined,
        baseUpdatedAt: undefined,
        before: undefined,
        after: proposedDocument(newDocument(defaultModelOf(models)), args),
      },
      models,
    );
  });
  useConversationClientTool(proposeAssistantChangesTool, async (args) => {
    const assistantID = String(args.assistantID);
    const [assistant, models] = await Promise.all([
      api().readAssistant(assistantID),
      api().listModels(),
    ]);
    const current = valueOf(assistant, "Assistant");
    const read = readVersions.get(assistantID);
    if (read === undefined) {
      throw new Error(
        "Call openAssistant first and propose from what it returns.",
      );
    }
    if (read !== current.updatedAt) {
      throw new Error(
        "The Assistant changed after you read it. Call openAssistant again and propose from what it returns.",
      );
    }
    return offer(
      {
        assistantID,
        baseUpdatedAt: current.updatedAt,
        before: current.document,
        after: proposedDocument(current.document, args),
      },
      valueOf(models, "models"),
    );
  });
  return null;
}
