/*
 * The Assistant of each case, and the End User its page signs in as.
 * `provisionCases.ts` writes these to the Organization; `demoBackend.ts` mints tokens for them.
 * <KEY>_MODEL (ROBOT_MODEL, TALLYFOX_MODEL, EXCHANGE_MODEL, CLINIC_MODEL) picks a model other than the catalogue default.
 */
import { clientToolDefinitions } from "../src/clientTools.js";
import { clinicAssistantName, clinicPrompt, clinicToolDefinitions } from "../src/clinic/clinicTools.js";
import { demoUser } from "../src/demoUser.js";
import { exchangeAssistantName, exchangePrompt, exchangeToolDefinitions } from "../src/exchange/exchangeTools.js";
import { robotAssistantName, robotPrompt, robotToolDefinitions } from "../src/robot/robotTools.js";
import { promptTemplate } from "./assistantPrompt.js";

export interface CaseAssistant {
  key: string;
  name: string;
  endUser: { endUserID: string; promptVariables?: Record<string, string> };
  knowledge?: URL;
  document: (allowedOrigins: string[]) => Record<string, unknown>;
}

const limits = { tokensPerEndUserPerDay: 2_000_000, concurrentTurnsPerEndUser: 2 };

export const caseAssistants: CaseAssistant[] = [
  {
    key: "robot",
    name: robotAssistantName,
    endUser: { endUserID: "robot-demo-visitor" },
    document: (allowedOrigins) => ({
      name: robotAssistantName,
      prompt: { template: robotPrompt, variables: [] },
      model: process.env.ROBOT_MODEL,
      limits,
      retentionMinutes: 60,
      allowedOrigins,
      dictation: true,
      clientTools: robotToolDefinitions,
    }),
  },
  {
    key: "exchange",
    name: exchangeAssistantName,
    endUser: { endUserID: "northbook-demo-trader" },
    document: (allowedOrigins) => ({
      name: exchangeAssistantName,
      prompt: { template: exchangePrompt, variables: [] },
      model: process.env.EXCHANGE_MODEL,
      limits,
      retentionMinutes: 60 * 24,
      allowedOrigins,
      dictation: true,
      clientTools: exchangeToolDefinitions,
    }),
  },
  {
    key: "clinic",
    name: clinicAssistantName,
    endUser: { endUserID: "juniper-demo-patient" },
    document: (allowedOrigins) => ({
      name: clinicAssistantName,
      prompt: { template: clinicPrompt, variables: [] },
      model: process.env.CLINIC_MODEL,
      limits,
      retentionMinutes: 60 * 24,
      allowedOrigins,
      dictation: true,
      clientTools: clinicToolDefinitions,
    }),
  },
  {
    key: "tallyfox",
    name: "Tallyfox in-app assistant",
    endUser: { endUserID: demoUser.endUserID, promptVariables: { firstName: demoUser.firstName, workspaceName: demoUser.workspaceName } },
    knowledge: new URL("../knowledge/", import.meta.url),
    document: (allowedOrigins) => ({
      name: "Tallyfox in-app assistant",
      prompt: { template: promptTemplate, variables: ["firstName", "workspaceName"] },
      model: process.env.TALLYFOX_MODEL,
      limits,
      retentionMinutes: 60 * 24 * 30,
      allowedOrigins,
      dictation: true,
      clientTools: clientToolDefinitions,
    }),
  },
];
