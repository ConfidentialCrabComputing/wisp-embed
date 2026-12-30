/* Self-check of the Copilot's scripted model and provisioned documents: tsx scripts/copilotCheck.ts */
import assert from "node:assert/strict";
import { copilotMarker } from "../../console/src/copilotAssistant.js";
import { pageSuggestions } from "../../console/src/copilotSuggestions.js";
import { copilotAssistant, copilotLink } from "./copilotProvision.js";
import { copilotResponder } from "./copilotResponder.js";
import type { ChatRequest } from "../../service/tests/helpers/tools.js";

const origin = "http://localhost:5173";

interface Call {
  name: string;
  args: unknown;
}

function deltasOf(frames: unknown): Record<string, unknown>[] {
  const deltas: Record<string, unknown>[] = [];
  for (const frame of frames as { data: unknown }[]) {
    const choices = (
      frame.data as { choices?: { delta?: Record<string, unknown> }[] }
    )?.choices;
    for (const choice of choices ?? []) {
      if (choice.delta) {
        deltas.push(choice.delta);
      }
    }
  }
  return deltas;
}

function textOf(frames: unknown): string {
  return deltasOf(frames)
    .map((delta) => delta.content)
    .filter((content) => typeof content === "string")
    .join("");
}

function callsOf(frames: unknown): Call[] {
  const calls: { name: string; args: string }[] = [];
  for (const delta of deltasOf(frames)) {
    const toolCalls = (delta.tool_calls ?? []) as {
      index: number;
      function: { name?: string; arguments: string };
    }[];
    for (const call of toolCalls) {
      calls[call.index] ??= { name: "", args: "" };
      const entry = calls[call.index] as { name: string; args: string };
      entry.name += call.function.name ?? "";
      entry.args += call.function.arguments;
    }
  }
  return calls.map((call) => ({
    name: call.name,
    args: JSON.parse(call.args),
  }));
}

interface Answered {
  name: string;
  result: unknown;
  status?: string;
}

function said(text: string, results: Answered[] = []): ChatRequest {
  const messages: ChatRequest["messages"] = [
    { role: "system", content: "copilot" },
    { role: "user", content: text },
  ];
  if (results.length === 0) {
    return { messages };
  }
  messages.push({
    role: "assistant",
    content: null,
    tool_calls: results.map((answered, index) => ({
      id: `c${index}`,
      type: "function",
      function: { name: answered.name, arguments: "{}" },
    })),
  });
  results.forEach((answered, index) => {
    let outcome: Record<string, unknown> = {
      status: "ok",
      result: answered.result,
    };
    if (answered.status === "error") {
      outcome = { status: "error", message: "refused" };
    }
    messages.push({
      role: "tool",
      content: JSON.stringify(outcome),
      tool_call_id: `c${index}`,
    });
  });
  return { messages };
}

function callsFor(text: string, results: Answered[] = []): Call[] {
  return callsOf(copilotResponder(said(text, results)));
}

function answerFor(text: string, results: Answered[]): string {
  return textOf(copilotResponder(said(text, results)));
}

assert.deepEqual(callsFor("Show me this month's usage"), [
  { name: "readUsage", args: {} },
  { name: "navigate", args: { page: "usage" } },
]);
assert.deepEqual(callsFor("How much usage this month?"), [
  { name: "readUsage", args: {} },
]);
assert.deepEqual(callsFor("Show my API keys"), [
  { name: "listAPIKeys", args: {} },
  { name: "navigate", args: { page: "apiKeys" } },
]);
assert.deepEqual(callsFor("Go to the members page"), [
  { name: "navigate", args: { page: "members" } },
]);
const assistants = [
  { assistantID: "a-1", name: "Tallyfox in-app assistant", model: "m" },
  { assistantID: "a-2", name: "Support", model: "m" },
];
assert.deepEqual(
  callsFor("Open the Tallyfox assistant", [
    { name: "listAssistants", result: { assistants } },
  ]),
  [{ name: "openAssistant", args: { assistantID: "a-1" } }],
  "a partial name finds the Assistant",
);
const addTool = "Add a tool trackOrder to the Tallyfox assistant";
assert.deepEqual(
  callsFor(addTool),
  [{ name: "listAssistants", args: {} }],
  "adding a tool starts by listing the Assistants, not by creating one",
);
assert.deepEqual(
  callsFor(addTool, [{ name: "listAssistants", result: { assistants } }]),
  [{ name: "openAssistant", args: { assistantID: "a-1" } }],
  "adding a tool reads the Assistant before it proposes",
);
const existingTool = {
  name: "findInvoices",
  description: "Finds invoices",
  parameters: { type: "object" },
  timeoutSeconds: 30,
};
const proposedTools = callsFor(addTool, [
  {
    name: "openAssistant",
    result: {
      opened: "Tallyfox in-app assistant",
      assistant: { assistantID: "a-1", clientTools: [existingTool] },
    },
  },
]);
assert.equal(proposedTools[0]?.name, "proposeAssistantChanges");
const proposedArgs = proposedTools[0]?.args as {
  clientTools: { name: string }[];
};
assert.deepEqual(
  proposedArgs.clientTools.map((tool) => tool.name),
  ["findInvoices", "trackOrder"],
  "adding a tool keeps the tools the Assistant has",
);
assert.deepEqual(
  proposedArgs.clientTools[0],
  existingTool,
  "an existing tool goes back unchanged",
);
const unknown = copilotResponder(
  said("Open the Zebra assistant", [
    { name: "listAssistants", result: { assistants } },
  ]),
);
assert.deepEqual(
  callsOf(unknown).map((call) => call.name),
  ["suggestFollowUps"],
  "an unknown name opens nothing",
);
assert.match(
  textOf(unknown),
  /^No Assistant has that name\.\nThe Organization has 2 Assistants:/,
);
assert.match(
  answerFor("List my assistants", [
    { name: "listAssistants", result: { assistants: assistants.slice(1) } },
  ]),
  /^The Organization has 1 Assistant:/,
);
const keysAnswer = answerFor("Show my API keys", [
  {
    name: "listAPIKeys",
    result: {
      keys: [
        {
          name: "backend",
          scope: "all Assistants",
          createdAt: "2026-11-01",
          lastUsedAt: null,
        },
      ],
    },
  },
  { name: "navigate", result: { opened: "apiKeys" } },
]);
assert.equal(keysAnswer.match(/The Organization has 1 API key:/g)?.length, 1);
assert.match(
  answerFor("List my API keys", [
    { name: "listAPIKeys", result: {}, status: "error" },
  ]),
  /could not run listAPIKeys/,
);

assert.deepEqual(
  copilotLink("org_copilot", "user_member"),
  { clerkOrganizationID: "org_copilot", memberUserID: "user_member" },
  "Wisp's own Organization is linked to the Copilot's Clerk Organization",
);
assert.equal(copilotLink("", "user_member"), undefined);
assert.equal(copilotLink("org_copilot", ""), undefined);
const copilot = copilotAssistant(origin, false);
interface Parameters {
  required?: string[];
  additionalProperties: boolean;
}

function parametersOf(name: string): Parameters {
  const tool = copilot.clientTools.find((entry) => entry.name === name);
  assert.ok(tool, `${name} is a tool of the Copilot`);
  return tool.parameters;
}
const proposalTools = {
  proposeAssistant: parametersOf("proposeAssistant"),
  proposeAssistantChanges: parametersOf("proposeAssistantChanges"),
};
assert.deepEqual(copilot.allowedOrigins, [origin]);
assert.equal(copilot.dictation, true);
assert.equal(copilot.realtimeDictation, true);
assert.equal(copilot.model, "scripted-demo");
assert.equal(copilotAssistant(origin, true).model, undefined);
assert.ok(copilot.prompt.template.startsWith(copilotMarker));
assert.match(copilot.prompt.template, /You change nothing yourself/);
assert.match(copilot.prompt.template, /Never say that a change is saved/);
assert.match(copilot.prompt.template, /Never write tables or headings/);
assert.deepEqual(copilot.prompt.variables, []);
assert.deepEqual(copilot.limits, {
  tokensPerEndUserPerDay: 2_000_000,
  concurrentTurnsPerEndUser: 2,
  imagesPerMessage: 0,
  documentsPerMessage: 0,
});
assert.equal(copilot.retentionMinutes, 1440);
const noArguments = {
  type: "object",
  properties: {},
  additionalProperties: false,
};
assert.deepEqual(
  Object.fromEntries(
    copilot.clientTools.map((tool) => [
      tool.name,
      { parameters: tool.parameters, timeoutSeconds: tool.timeoutSeconds },
    ]),
  ),
  {
    navigate: {
      parameters: {
        type: "object",
        properties: {
          page: {
            type: "string",
            enum: ["assistants", "apiKeys", "usage", "members"],
          },
        },
        required: ["page"],
        additionalProperties: false,
      },
      timeoutSeconds: 15,
    },
    listAssistants: { parameters: noArguments, timeoutSeconds: 15 },
    openAssistant: {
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
    readUsage: { parameters: noArguments, timeoutSeconds: 15 },
    listAPIKeys: { parameters: noArguments, timeoutSeconds: 15 },
    proposeAssistant: {
      parameters: proposalTools.proposeAssistant,
      timeoutSeconds: 15,
    },
    proposeAssistantChanges: {
      parameters: proposalTools.proposeAssistantChanges,
      timeoutSeconds: 15,
    },
    suggestFollowUps: {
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
  },
  "the Copilot gets its read and navigate tools, two proposal tools and its follow-up questions, with strict arguments",
);
assert.deepEqual(proposalTools.proposeAssistant.required, [
  "name",
  "promptTemplate",
]);
assert.deepEqual(proposalTools.proposeAssistantChanges.required, [
  "assistantID",
]);
for (const parameters of Object.values(proposalTools)) {
  assert.equal(parameters.additionalProperties, false);
}
assert.ok(copilot.clientTools.every((tool) => tool.description.length > 0));
const created = callsFor("Create an assistant named Orders helper");
assert.equal(created[0]?.name, "proposeAssistant");
assert.deepEqual(Object.keys(created[0]?.args as Record<string, unknown>), [
  "name",
  "promptTemplate",
]);
assert.equal((created[0]?.args as { name: string }).name, "Orders helper");
assert.deepEqual(callsFor("Rename the Support assistant to Help desk"), [
  { name: "listAssistants", args: {} },
]);
assert.deepEqual(
  callsFor("Rename the Support assistant to New desk"),
  [{ name: "listAssistants", args: {} }],
  "a rename to a name with a create word stays a rename",
);
assert.deepEqual(
  callsFor("Rename the Support assistant to Help desk", [
    { name: "listAssistants", result: { assistants } },
  ]),
  [
    {
      name: "proposeAssistantChanges",
      args: { assistantID: "a-2", name: "Help desk" },
    },
  ],
  "a rename proposes only the new name",
);
assert.deepEqual(
  callsFor("Rename the Support assistant to Tallyfox back to school", [
    { name: "listAssistants", result: { assistants } },
  ]),
  [
    {
      name: "proposeAssistantChanges",
      args: { assistantID: "a-2", name: "Tallyfox back to school" },
    },
  ],
  "a rename finds the Assistant before the first 'to' and keeps the whole new name",
);
assert.match(
  answerFor("Create an assistant", [
    {
      name: "proposeAssistant",
      result: { state: "waitingForMember", proposalID: "p1" },
    },
  ]),
  /Nothing is saved until you select \*\*Accept\*\*/,
);
assert.match(
  answerFor("Create an assistant", [
    {
      name: "proposeAssistant",
      result: {
        state: "invalid",
        issues: [{ path: "model", message: "The model is not offered." }],
      },
    },
  ]),
  /^The proposal has issues:\n- model: The model is not offered\.$/,
);
const tallyfox = {
  opened: "Tallyfox in-app assistant",
  assistant: {
    assistantID: "a-1",
    model: "scripted-demo",
    promptTemplate: "You are Tallyfox Assistant. All amounts are in euros (€).",
    clientTools: [{ name: "findInvoices" }],
  },
};
const dollars = "Update the assistant we need to use dollar and not euro.";
assert.deepEqual(callsFor(dollars), [{ name: "listAssistants", args: {} }]);
assert.deepEqual(
  callsFor("How much usage this month in dollars?"),
  [{ name: "readUsage", args: {} }],
  "a usage question that names dollars stays a usage question",
);
assert.deepEqual(
  callsFor(dollars, [{ name: "listAssistants", result: { assistants } }]),
  [{ name: "openAssistant", args: { assistantID: "a-1" } }],
  "an editor request reads the first Assistant when none is named",
);
assert.deepEqual(
  callsFor(dollars, [{ name: "openAssistant", result: tallyfox }]),
  [
    {
      name: "proposeAssistantChanges",
      args: {
        assistantID: "a-1",
        promptTemplate:
          "You are Tallyfox Assistant. All amounts are in US dollars ($).",
      },
    },
  ],
  "amounts in dollars propose only the changed prompt",
);
assert.match(
  answerFor(dollars, [
    {
      name: "openAssistant",
      result: {
        ...tallyfox,
        assistant: { ...tallyfox.assistant, promptTemplate: "Hello." },
      },
    },
  ]),
  /does not mention euros/,
);
assert.equal(
  answerFor("Summarize this Assistant", [
    { name: "openAssistant", result: tallyfox },
  ]),
  "**Tallyfox in-app assistant** runs on `scripted-demo`.\n\n- Prompt: You are Tallyfox Assistant.\n- 1 Client Tool: `findInvoices`",
);
const clearer = callsFor("Suggest a clearer prompt for this Assistant", [
  { name: "openAssistant", result: tallyfox },
]);
assert.equal(clearer[0]?.name, "proposeAssistantChanges");
assert.match(
  (clearer[0]?.args as { promptTemplate: string }).promptTemplate,
  /^You are Tallyfox Assistant\. All amounts are in euros \(€\)\.\n\nAnswer in short sentences/,
);
assert.deepEqual(
  callsFor("List my assistants", [
    { name: "listAssistants", result: { assistants } },
  ]),
  [
    {
      name: "suggestFollowUps",
      args: {
        suggestions: [
          "Summarize Tallyfox in-app assistant",
          "Suggest a clearer prompt for Tallyfox in-app assistant",
        ],
      },
    },
  ],
  "an answer ends with follow-up questions",
);
const usage = {
  month: "2026-12",
  monthlyTokenLimit: 100,
  usedTokens: 0,
  remainingTokens: 100,
  assistants: [],
};
assert.deepEqual(
  callsFor("Show me this month's usage", [
    { name: "readUsage", result: usage },
  ]),
  [
    {
      name: "suggestFollowUps",
      args: {
        suggestions: [
          "Which Assistant uses the most tokens?",
          "List my Assistants",
        ],
      },
    },
  ],
);
const afterFollowUps = said("List my assistants", [
  { name: "suggestFollowUps", result: { shown: true } },
]);
assert.deepEqual(callsOf(copilotResponder(afterFollowUps)), []);
assert.equal(
  textOf(copilotResponder(afterFollowUps)),
  "",
  "the model writes nothing after its follow-up questions",
);
const pages = [
  { view: "assistants" },
  { view: "knowledgeBase", assistantID: "a-1" },
  { view: "apiKeys" },
  { view: "usage" },
  { view: "members" },
] as const;
for (const page of pages) {
  for (const suggestion of pageSuggestions(page).suggestions) {
    const answer = copilotResponder(said(suggestion));
    assert.ok(
      callsOf(answer).length > 0 ||
        !textOf(answer).startsWith("I can read your Assistants"),
      `the scripted model answers the suggestion "${suggestion}"`,
    );
  }
}
console.log("copilot: ok");
