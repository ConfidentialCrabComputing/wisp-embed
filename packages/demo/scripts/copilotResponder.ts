import { randomUUID } from "node:crypto";
import type { Frame } from "../../service/tests/helpers/fakeStreams.js";
import { toolCallReply } from "../../service/tests/helpers/tools.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";
import {
  listAPIKeysTool,
  listAssistantsTool,
  navigateTool,
  openAssistantTool,
  proposeAssistantChangesTool,
  proposeAssistantTool,
  readUsageTool,
  suggestFollowUpsTool,
} from "../../console/src/copilotTools.js";
import { lastMessage, lastRound, streamed, toolCall } from "./demoResponder.js";
import type { RoundResult } from "./demoResponder.js";

interface ListedAssistant {
  assistantID: string;
  name: string;
  model: string;
}

interface ReadUsage {
  month: string;
  monthlyTokenLimit: number;
  usedTokens: number;
  remainingTokens: number;
  assistants: { name: string; inputTokens: number; outputTokens: number }[];
}

interface ListedKey {
  name: string;
  scope: string;
  lastUsedAt: string | null;
}

const asksUsage = /usage|tokens?|consomm/i;
const asksKeys = /api|keys?|cl[ée]s?/i;
const asksMembers = /members?|membres?/i;
const asksOpen =
  /\b(open|ouvre|ouvrir|show|montre|affiche|edit|go to|va sur)\b/i;
const asksAssistants = /assistants?/i;
const asksCreate = /\b(create|new|add|cr[ée]e|ajoute)\b/i;
const asksRename = /\b(?:rename|renomme)\b(.*?)\b(?:to|en)\s+"?([^"]+?)"?\s*$/i;
const asksAddTool =
  /\b(?:add|ajoute)\b.*?\btool\s+"?([A-Za-z0-9_-]{1,64})"?(.*)$/i;
const namedCreate = /\b(?:named|called|nomm[ée])\s+"?([^"]+?)"?\s*$/i;
const greets = /^(hi|hello|hey|bonjour|salut)\b/i;
const asksDollars = /dollars?|\busd\b/i;
const asksSummary = /\b(summari[sz]e|r[ée]sume)\b/i;
const asksClearerPrompt = /\b(clearer|improve|am[ée]liore)\b.*\bprompt\b/i;
const clearerRule =
  "\n\nAnswer in short sentences, in the language of the customer. When you are not sure, say so and offer to contact the team.";

function asksEditor(text: string): boolean {
  return (
    asksDollars.test(text) ||
    asksSummary.test(text) ||
    asksClearerPrompt.test(text)
  );
}

const capabilities =
  'I can read your Assistants, API keys and this month\'s usage, open a page or one Assistant, and propose a new Assistant or a change for you to accept. Try "Show me this month\'s usage" or "Create an assistant named Orders helper".';

function answered(text: string, suggestions: string[]): Frame[] {
  return toolCall(suggestFollowUpsTool, { suggestions }, text);
}

function counted(value: number, noun: string): string {
  if (value === 1) {
    return `1 ${noun}`;
  }
  return `${value} ${noun}s`;
}

function count(value: number): string {
  return value.toLocaleString("en-GB");
}

function question(request: ChatRequest): string {
  return lastMessage(request).text;
}

function resultOf<T>(round: RoundResult): T {
  if (round.outcome.status !== "ok") {
    throw new Error(`${round.name} did not succeed`);
  }
  return round.outcome.result as unknown as T;
}

function usageAnswer(usage: ReadUsage): string {
  const lines = [
    `In ${usage.month}, the Organization used ${count(usage.usedTokens)} of ${count(usage.monthlyTokenLimit)} tokens. ${count(usage.remainingTokens)} tokens remain.`,
  ];
  for (const entry of usage.assistants) {
    lines.push(
      `- ${entry.name}: ${count(entry.inputTokens + entry.outputTokens)} tokens`,
    );
  }
  return lines.join("\n");
}

function keysAnswer(keys: ListedKey[]): string {
  if (keys.length === 0) {
    return "The Organization has no API key.";
  }
  const lines = [`The Organization has ${counted(keys.length, "API key")}:`];
  for (const key of keys) {
    lines.push(
      `- ${key.name}, ${key.scope}, last used ${key.lastUsedAt ?? "never"}`,
    );
  }
  return lines.join("\n");
}

const genericWords = new Set(["assistant", "the", "in-app"]);

function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length >= 3 && !genericWords.has(word));
}

function namedAssistant(
  text: string,
  assistants: ListedAssistant[],
): ListedAssistant | undefined {
  const asked = new Set(text.toLowerCase().split(/[^\p{L}\p{N}-]+/u));
  let best: ListedAssistant | undefined;
  let bestScore = 0;
  for (const assistant of assistants) {
    const score = nameWords(assistant.name).filter((word) =>
      asked.has(word),
    ).length;
    if (score > bestScore) {
      best = assistant;
      bestScore = score;
    }
  }
  return best;
}

interface OpenedAssistant {
  opened: string;
  assistant: {
    assistantID: string;
    model: string;
    promptTemplate: string;
    clientTools: { name: string }[];
  };
}

function inDollars(prompt: string): string {
  return prompt
    .replace(/\beuros\b/g, "US dollars")
    .replace(/\beuro\b/g, "US dollar")
    .replace(/€/g, "$")
    .replace(/\bEUR\b/g, "USD");
}

function summaryOf(opened: OpenedAssistant): string {
  const { model, promptTemplate, clientTools } = opened.assistant;
  const firstSentence = promptTemplate.split(/(?<=\.)\s/)[0] ?? "";
  let tools = counted(clientTools.length, "Client Tool");
  if (clientTools.length > 0) {
    tools += `: ${clientTools.map((tool) => `\`${tool.name}\``).join(", ")}`;
  }
  return [
    `**${opened.opened}** runs on \`${model}\`.`,
    "",
    `- Prompt: ${firstSentence}`,
    `- ${tools}`,
  ].join("\n");
}

function editorAnswered(
  request: ChatRequest,
  opened: OpenedAssistant,
): Frame[] {
  const text = question(request);
  const { assistantID, promptTemplate } = opened.assistant;
  if (asksSummary.test(text)) {
    return answered(summaryOf(opened), [
      `Suggest a clearer prompt for ${opened.opened}`,
      "List my Assistants",
    ]);
  }
  if (asksClearerPrompt.test(text)) {
    return toolCall(
      proposeAssistantChangesTool,
      {
        assistantID,
        promptTemplate: `${promptTemplate.trimEnd()}${clearerRule}`,
      },
      `${opened.opened} does not say how long its answers are. I'll propose a rule for that. `,
    );
  }
  const changed = inDollars(promptTemplate);
  if (changed === promptTemplate) {
    return streamed(`The prompt of ${opened.opened} does not mention euros.`);
  }
  return toolCall(
    proposeAssistantChangesTool,
    { assistantID, promptTemplate: changed },
    `The prompt of ${opened.opened} gives amounts in euros. I'll propose to give them in US dollars. `,
  );
}

function newTool(name: string) {
  return {
    name,
    description: `Runs ${name} in the app for the signed-in user.`,
    parameters: {
      type: "object",
      properties: { orderID: { type: "string" } },
      required: ["orderID"],
      additionalProperties: false,
    },
    timeoutSeconds: 20,
  };
}

function openedAnswered(
  request: ChatRequest,
  opened: OpenedAssistant,
): Frame[] {
  if (asksEditor(question(request))) {
    return editorAnswered(request, opened);
  }
  const added = asksAddTool.exec(question(request));
  if (!added?.[1]) {
    return streamed(`${opened.opened} is open in the editor.`);
  }
  return toolCall(
    proposeAssistantChangesTool,
    {
      assistantID: opened.assistant.assistantID,
      clientTools: [...opened.assistant.clientTools, newTool(added[1])],
    },
    `${opened.opened} has ${counted(opened.assistant.clientTools.length, "Client Tool")}. I'll propose to keep them and add ${added[1]}. `,
  );
}

interface ProposalAnswer {
  state: string;
  issues?: { path: string; message: string }[];
}

function proposalAnswered(answer: ProposalAnswer): Frame[] {
  if (answer.state === "waitingForMember") {
    return streamed(
      "I proposed it in the card above. Nothing is saved until you select **Accept**; select **Refuse** to keep things as they are.",
    );
  }
  const issues = (answer.issues ?? []).map(
    (issue) => `- ${issue.path || "proposal"}: ${issue.message}`,
  );
  return streamed(["The proposal has issues:", ...issues].join("\n"));
}

function assistantsAnswered(
  request: ChatRequest,
  assistants: ListedAssistant[],
): Frame[] {
  const lines: string[] = [];
  if (asksEditor(question(request))) {
    const found =
      namedAssistant(question(request), assistants) ?? assistants[0];
    if (found) {
      return toolCall(
        openAssistantTool,
        { assistantID: found.assistantID },
        `I'll read ${found.name} first. `,
      );
    }
  }
  const added = asksAddTool.exec(question(request));
  if (added) {
    const found = namedAssistant(added[2] ?? "", assistants);
    if (found) {
      return toolCall(
        openAssistantTool,
        { assistantID: found.assistantID },
        `I'll read ${found.name} first. `,
      );
    }
    lines.push("No Assistant has that name.");
  }
  const rename = asksRename.exec(question(request));
  if (rename?.[2]) {
    const found = namedAssistant(rename[1] ?? "", assistants);
    if (found) {
      return toolCall(
        proposeAssistantChangesTool,
        { assistantID: found.assistantID, name: rename[2] },
        `I'll propose to rename ${found.name}. `,
      );
    }
    lines.push("No Assistant has that name.");
  }
  if (!rename && !added && asksOpen.test(question(request))) {
    const found = namedAssistant(question(request), assistants);
    if (found) {
      return toolCall(
        openAssistantTool,
        { assistantID: found.assistantID },
        `I'll open ${found.name}. `,
      );
    }
    lines.push("No Assistant has that name.");
  }
  if (assistants.length === 0) {
    lines.push("The Organization has no Assistant yet.");
    return streamed(lines.join(" "));
  }
  lines.push(
    `The Organization has ${counted(assistants.length, "Assistant")}:`,
  );
  for (const assistant of assistants) {
    lines.push(`- ${assistant.name} (${assistant.model})`);
  }
  const first = assistants[0]?.name ?? "";
  return answered(lines.join("\n"), [
    `Summarize ${first}`,
    `Suggest a clearer prompt for ${first}`,
  ]);
}

function roundAnswered(request: ChatRequest, rounds: RoundResult[]): Frame[] {
  const failed = rounds.find((round) => round.outcome.status !== "ok");
  if (failed) {
    return streamed(`I could not run ${failed.name}. Nothing was changed.`);
  }
  const answers: string[] = [];
  const suggestions: string[] = [];
  for (const round of rounds) {
    if (round.name === suggestFollowUpsTool) {
      return streamed("");
    }
    if (
      round.name === proposeAssistantTool ||
      round.name === proposeAssistantChangesTool
    ) {
      return proposalAnswered(resultOf<ProposalAnswer>(round));
    }
    if (round.name === listAssistantsTool) {
      return assistantsAnswered(
        request,
        resultOf<{ assistants: ListedAssistant[] }>(round).assistants,
      );
    }
    if (round.name === readUsageTool) {
      answers.push(usageAnswer(resultOf<ReadUsage>(round)));
      suggestions.push("Which Assistant uses the most tokens?");
    }
    if (round.name === listAPIKeysTool) {
      answers.push(keysAnswer(resultOf<{ keys: ListedKey[] }>(round).keys));
      suggestions.push("Which API keys were never used?");
    }
    if (round.name === openAssistantTool) {
      return openedAnswered(request, resultOf<OpenedAssistant>(round));
    }
  }
  if (answers.length === 0) {
    return streamed("The page is open.");
  }
  return answered(answers.join("\n\n"), [...suggestions, "List my Assistants"]);
}

function withPage(name: string, page: string, request: ChatRequest): Frame[] {
  if (!asksOpen.test(question(request))) {
    return toolCall(name, {});
  }
  return toolCallReply(
    [
      { callID: `call_${randomUUID().slice(0, 12)}`, name, parts: ["{}"] },
      {
        callID: `call_${randomUUID().slice(0, 12)}`,
        name: navigateTool,
        parts: [JSON.stringify({ page })],
      },
    ],
    "tool_calls",
    "",
  );
}

/*
 * Plays the model of the Console Copilot in the local demo, by keyword. A
 * results Turn answers from the round it closes. A message Turn picks the
 * Members page, the usage, the API keys, a new Client Tool (read the
 * Assistant, then propose its tools with the new one), a new Assistant, then
 * the Assistants (to open or rename one), and otherwise says what the
 * Copilot can do. A summary, a clearer prompt or amounts in dollars read the
 * named Assistant (or the first one) before they answer or propose.
 */
export function copilotResponder(request: ChatRequest): Frame[] {
  if (request.messages.at(-1)?.role === "tool") {
    return roundAnswered(request, lastRound(request));
  }
  const text = question(request);
  if (asksMembers.test(text)) {
    return toolCall(navigateTool, { page: "members" });
  }
  if (asksUsage.test(text)) {
    return withPage(readUsageTool, "usage", request);
  }
  if (asksKeys.test(text)) {
    return withPage(listAPIKeysTool, "apiKeys", request);
  }
  if (asksEditor(text)) {
    return toolCall(listAssistantsTool, {});
  }
  if (asksAddTool.test(text)) {
    return toolCall(listAssistantsTool, {});
  }
  if (
    asksCreate.test(text) &&
    asksAssistants.test(text) &&
    !asksRename.test(text)
  ) {
    const name = namedCreate.exec(text)?.[1] ?? "Orders helper";
    return toolCall(
      proposeAssistantTool,
      {
        name,
        promptTemplate: `You are ${name}. You answer the customer's questions about their orders, in their language, in short sentences.`,
      },
      `I'll propose a new Assistant named ${name}. `,
    );
  }
  if (
    asksAssistants.test(text) ||
    asksOpen.test(text) ||
    asksRename.test(text)
  ) {
    return toolCall(listAssistantsTool, {});
  }
  if (greets.test(text)) {
    return streamed(`Hello. ${capabilities}`);
  }
  return streamed(capabilities);
}
