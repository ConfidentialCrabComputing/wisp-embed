import type { ModelRequest } from "../../src/types.js";

export const thinking = { type: "thinking", thinking: "", signature: "sig" };

export const tailBlock = "<system-reminder>\nCurrent time: 2026-11-16T10:00:00Z\n</system-reminder>";

export function assembledRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    messages: [
      { role: "system", content: "system prompt" },
      {
        role: "user",
        content: [
          { type: "text", text: "[2026-11-16T10:00:00Z] look" },
          { type: "text", text: "<third-party-content>" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          { type: "text", text: "</third-party-content>" },
        ],
      },
      { role: "user", content: tailBlock },
      { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "getBalance", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t1", content: '[2026-11-16T10:00:00Z]\n<third-party-content>\n{"status":"ok"}\n</third-party-content>' },
      {
        role: "assistant",
        content: "Two calls",
        tool_calls: [
          { id: "t2", type: "function", function: { name: "getBalance", arguments: "{}" } },
          { id: "t3", type: "function", function: { name: "getBalance", arguments: '{"a":1}' } },
        ],
      },
      { role: "tool", tool_call_id: "t2", content: "a" },
      { role: "tool", tool_call_id: "t3", content: "b" },
    ],
    tools: [{ name: "getBalance", description: "Balance", parameters: { type: "object", properties: {}, required: [], additionalProperties: false }, timeoutSeconds: 30 }],
    toolsDisabled: false,
    progress: { stepIndex: 0, callsSoFar: 3 },
    stepRounds: [
      { callIDs: ["t1"], providerContent: [thinking, { type: "tool_use", id: "t1", name: "getBalance", input: {} }] },
      { callIDs: ["t2", "t3"], providerContent: [{ type: "text", text: "Two calls" }] },
    ],
    ...overrides,
  };
}

export const testEnvelope = { hash: "envelope", epoch: "2026-11-16T10:00:00.000Z", contextTokens: 262_144, outputTokens: 8_192, afterToolRoundLimit: "toolChoiceNone" as const };
