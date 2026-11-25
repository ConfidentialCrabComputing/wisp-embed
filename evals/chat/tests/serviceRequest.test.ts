import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { cases } from "../src/caseSet.js";
import { createOracleClient } from "../src/clients/scriptedClients.js";
import { runConversation, startsWithTimeMarker, startTrajectory } from "../src/conversation.js";
import type { RunSettings } from "../src/conversation.js";
import { templateFor } from "../src/prompts.js";
import { assembledMessages, createStore, envelopeFiles, evaluationAssistant, requestEnvelope, stepTime, storeMessage } from "../src/serviceRequest.js";
import type { EvalCase, ModelClient, ModelRequest } from "../src/types.js";

const settings: RunSettings = {
  maxToolRounds: 8,
  retry: { maxAttempts: 1, baseDelayMs: 0, sleep: async () => undefined, random: () => 0 },
  dataDirectory: path.join(import.meta.dirname, "..", "data"),
};
const packageRoot = path.join(import.meta.dirname, "..");
const servicePrompt = readFileSync(path.join(packageRoot, "prompts", "service.md"), "utf8").trim();

function caseNamed(caseID: string): EvalCase {
  const found = cases.find((evalCase) => evalCase.caseID === caseID);
  if (!found) {
    throw new Error(caseID);
  }
  return found;
}

async function requestsOf(evalCase: EvalCase, client: ModelClient = createOracleClient(evalCase)): Promise<ModelRequest[]> {
  const requests: ModelRequest[] = [];
  const recording: ModelClient = {
    complete: (request, signal) => {
      requests.push(structuredClone(request));
      return client.complete(request, signal);
    },
  };
  await runConversation(evalCase, startTrajectory(evalCase, 0), recording, settings, new AbortController().signal);
  return requests;
}

const reminder = (time: string) => ({ role: "user", content: `<system-reminder>\nCurrent time: ${time}\n</system-reminder>` });

describe("the request the harness sends", () => {
  it("is the service's assembled request: its prompt, the step's time on messages and results, framed results and the reminder after the latest message", async () => {
    const balance = caseNamed("balance.direct.en");
    const question = `[2026-11-16T10:00:00Z] ${balance.steps[0]?.userText ?? ""}`;
    const [first, second] = await requestsOf(balance);
    expect(first?.messages).toEqual([
      { role: "system", content: `${servicePrompt}\n\n${templateFor("direct")}` },
      { role: "user", content: question },
      reminder("2026-11-16T10:00:00Z"),
    ]);
    expect(second?.messages.slice(1)).toEqual([
      { role: "user", content: question },
      reminder("2026-11-16T10:00:00Z"),
      { role: "assistant", content: null, tool_calls: [{ id: "oracle_0", type: "function", function: { name: "getBalance", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "oracle_0", content: expect.stringMatching(/^\[2026-11-16T10:00:00Z\]\n<third-party-content>\n\{"status":"ok","result":\{.+\}\}\n<\/third-party-content>$/) },
    ]);
    expect([first?.tools, first?.toolsDisabled, second?.progress]).toEqual([evaluationAssistant("direct").clientTools, false, { stepIndex: 0, callsSoFar: 1 }]);
  });

  it("moves to the next minute on the next step, drops the earlier reminder and replays answers without a time", async () => {
    const requests = await requestsOf(caseNamed("linkMissingAmount.direct.en"));
    const opening = requests.find((request) => request.progress.stepIndex === 1);
    const [system, firstMessage, answer, secondMessage, tail] = opening?.messages ?? [];
    expect(system?.role).toBe("system");
    expect([firstMessage?.content, answer?.role, answer?.content]).toEqual([expect.stringMatching(/^\[2026-11-16T10:00:00Z\] /), "assistant", expect.not.stringMatching(/^\[/)]);
    expect([secondMessage?.content, tail]).toEqual([expect.stringMatching(/^\[2026-11-16T10:01:00Z\] /), reminder("2026-11-16T10:01:00Z")]);
    expect(opening?.messages.filter((message) => message.role === "user" && String(message.content).startsWith("<system-reminder>"))).toHaveLength(1);
  });

  it("frames an image as third-party data and sends a declined result as the SDK now stores it", async () => {
    const [imageRequest] = await requestsOf(caseNamed("invoiceFromImage.router.en"));
    expect(imageRequest?.messages[1]?.content).toEqual([
      { type: "text", text: expect.stringMatching(/^\[2026-11-16T10:00:00Z\] Create this invoice/) },
      { type: "text", text: "<third-party-content>" },
      { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/png;base64,iVBOR/) } },
      { type: "text", text: "</third-party-content>" },
    ]);
    const declinedRequests = await requestsOf(caseNamed("declinedLink.router.en"));
    const results = declinedRequests.at(-1)?.messages.filter((message) => message.role === "tool").map((message) => message.content) ?? [];
    expect(results.at(-1)).toContain('{"status":"declined","message":"The End User declined the confirmation card. Nothing was saved."}');
  });

  it("refuses a conversation that would not fit the context budget whole", () => {
    const store = createStore();
    storeMessage(store, "x".repeat(2_000_000), [], stepTime(0));
    expect(() => assembledMessages(store, evaluationAssistant("direct"), stepTime(0))).toThrow("no longer fits the context budget whole");
  });
});

describe("the request envelope", () => {
  it("names the service's assembler, its prompt and the harness's conversion, with the time scheme and budget", () => {
    expect(envelopeFiles).toEqual(expect.arrayContaining(["packages/service/src/requestAssembly.ts", "packages/service/src/servicePrompt.ts", "evals/chat/src/serviceRequest.ts"]));
    const envelope = requestEnvelope(packageRoot);
    expect(envelope).toEqual({ hash: expect.stringMatching(/^[0-9a-f]{64}$/), epoch: "2026-11-16T10:00:00.000Z", contextTokens: 262_144, outputTokens: 8_192, afterToolRoundLimit: "toolChoiceNone" });
    expect(requestEnvelope(packageRoot)).toEqual(envelope);
  });

  it("describes both shapes as valid Assistants whose template is the Organization's prompt", () => {
    expect([evaluationAssistant("router").clientTools.map((tool) => tool.name), evaluationAssistant("direct").clientTools.length]).toEqual([["findActions", "runAction"], 25]);
    expect(evaluationAssistant("router").prompt).toEqual({ template: templateFor("router"), variables: [] });
  });

  it("recognizes a reply that starts with a stored time", () => {
    expect([startsWithTimeMarker("[2026-11-16T10:00:00Z] Done."), startsWithTimeMarker("  [2026-11-16T10:00:00Z]"), startsWithTimeMarker("Done at [2026-11-16T10:00:00Z]"), startsWithTimeMarker("[2026-11-16] Done")]).toEqual([true, true, false, false]);
  });
});
