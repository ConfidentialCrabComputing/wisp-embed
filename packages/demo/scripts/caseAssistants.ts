/*
 * The Assistant of each case, and the End User its page signs in as.
 * `provisionCases.ts` writes these to the Organization; `demoBackend.ts` mints tokens for them.
 * <KEY>_MODEL (ROBOT_MODEL, TALLYFOX_MODEL, EXCHANGE_MODEL, CLINIC_MODEL, HR_MODEL) picks a model other than the catalogue default.
 */
import { clientToolDefinitions } from "../src/clientTools.js";
import { clinicAssistantName, clinicPrompt, clinicToolDefinitions } from "../src/clinic/clinicTools.js";
import { demoUser } from "../src/demoUser.js";
import { exchangeAssistantName, exchangePrompt, exchangeToolDefinitions } from "../src/exchange/exchangeTools.js";
import { people, promptVariablesOf } from "../src/hr/hr.js";
import type { Person } from "../src/hr/hr.js";
import { hrAssistantName, hrPrompt, hrPromptVariables, hrToolDefinitions } from "../src/hr/hrTools.js";
import { robotAssistantName, robotPrompt, robotToolDefinitions } from "../src/robot/robotTools.js";
import { promptTemplate } from "./assistantPrompt.js";

interface EndUser {
  endUserID: string;
  promptVariables?: Record<string, string>;
}

function hrEndUser(person: Person): EndUser {
  return { endUserID: person.endUserID, promptVariables: promptVariablesOf(person) };
}

export interface CaseAssistant {
  key: string;
  name: string;
  endUser: EndUser;
  /* For a case whose page can sign in as several people: the End User of each, read at every mint because the variables hold dates. */
  people?: () => Record<string, EndUser>;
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
    key: "hr",
    name: hrAssistantName,
    endUser: hrEndUser(people[0] as Person),
    people: () => Object.fromEntries(people.map((person) => [person.key, hrEndUser(person)])),
    knowledge: new URL("../knowledge-hr/", import.meta.url),
    document: (allowedOrigins) => ({
      name: hrAssistantName,
      prompt: { template: hrPrompt, variables: hrPromptVariables },
      model: process.env.HR_MODEL,
      limits,
      retentionMinutes: 60 * 24,
      allowedOrigins,
      dictation: true,
      clientTools: hrToolDefinitions,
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
