import { describe, expect, it } from "vitest";
import type { StoredEntry } from "../src/conversations.js";
import type { EntryContent } from "../src/entryCodec.js";
import { assembleRequest } from "../src/requestAssembly.js";
import { servicePrompt } from "../src/servicePrompt.js";
import { testDocument } from "./helpers/api.js";

const document = testDocument({ prompt: { template: "Help.", variables: [] } }) as Parameters<typeof assembleRequest>[0];

function entries(...contents: [string, EntryContent][]): StoredEntry[] {
  return contents.map(([turnID, content], index) => ({ sequence: index + 1, turnID, createdAt: "", content }));
}

const round: EntryContent = {
  kind: "toolCalls",
  text: "",
  calls: [
    { callID: "a", name: "getBalance", arguments: { currency: "EUR" } },
    { callID: "b", name: "getBalance", arguments: {}, problem: "malformedArguments" },
  ],
};
const answers: EntryContent = {
  kind: "toolResults",
  results: [
    { callID: "a", outcome: { status: "ok", result: 42 } },
    { callID: "b", outcome: { status: "error", message: "Bad arguments" } },
  ],
};
const replayedRound = [
  {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "a", type: "function", function: { name: "getBalance", arguments: '{"currency":"EUR"}' } },
      { id: "b", type: "function", function: { name: "getBalance", arguments: "{}" } },
    ],
  },
  { role: "tool", tool_call_id: "a", content: '{"status":"ok","result":42}' },
  { role: "tool", tool_call_id: "b", content: '{"status":"error","message":"Bad arguments"}' },
];

describe("replaying tool rounds to the model", () => {
  it("sends the round's calls, then one tool message per result in call order, for the results Turn", () => {
    const history = entries(["t1", { kind: "endUserMessage", text: "Balance?" }], ["t1", round], ["t2", answers]);
    expect(assembleRequest(document, {}, history, "t2")).toEqual([{ role: "system", content: `${servicePrompt}\n\nHelp.` }, { role: "user", content: "Balance?" }, ...replayedRound]);
  });

  it("keeps a round and its results when the Turn after them failed, and keeps the preamble text", () => {
    const withText = { ...round, text: "Let me check." };
    const history = entries(
      ["t1", { kind: "endUserMessage", text: "Balance?" }],
      ["t1", withText],
      ["t2", answers],
      ["t2", { kind: "turnFailed", reason: "modelFailed" }],
      ["t3", { kind: "endUserMessage", text: "Again?" }],
    );
    const replayed = assembleRequest(document, {}, history, "t3");
    expect(replayed.slice(1)).toEqual([{ role: "user", content: "Balance?" }, { ...replayedRound[0], content: "Let me check." }, ...replayedRound.slice(1), { role: "user", content: "Again?" }]);
  });

  it("leaves out a round without results and an answered chain's failures", () => {
    const history = entries(
      ["t1", { kind: "endUserMessage", text: "Balance?" }],
      ["t1", round],
      ["t2", answers],
      ["t2", round],
      ["t3", answers],
      ["t3", { kind: "assistantMessage", text: "42" }],
      ["t4", { kind: "endUserMessage", text: "Unanswered" }],
      ["t4", round],
    );
    expect(assembleRequest(document, {}, history, "t9").map((message) => message.role)).toEqual(["system", "user", "assistant", "tool", "tool", "assistant", "tool", "tool", "assistant", "user"]);
  });
});
