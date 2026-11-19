import { describe, expect, it } from "vitest";
import { toAnthropicRequest } from "../src/clients/anthropicMessages.js";
import { InfraError } from "../src/types.js";
import { assembledRequest, thinking } from "./helpers/requests.js";

describe("the Messages API form of the assembled request", () => {
  it("disables tools with tool_choice none when the service would", () => {
    expect(toAnthropicRequest(assembledRequest()).toolChoice).toBeUndefined();
    expect(toAnthropicRequest(assembledRequest({ toolsDisabled: true })).toolChoice).toEqual({ type: "none" });
  });

  it("leaves out an empty answer and puts a message after results in the same user turn, results first", () => {
    const converted = toAnthropicRequest(
      assembledRequest({
        messages: [
          { role: "system", content: "system prompt" },
          { role: "user", content: "[2026-11-16T10:00:00Z] first" },
          { role: "assistant", content: "" },
          { role: "user", content: "[2026-11-16T10:01:00Z] second" },
          { role: "assistant", content: "Checking", tool_calls: [{ id: "t9", type: "function", function: { name: "getBalance", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "t9", content: "r" },
          { role: "user", content: "[2026-11-16T10:02:00Z] third" },
        ],
        stepRounds: [{ callIDs: ["t9"], providerContent: [] }],
      }),
    );
    expect(converted.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "[2026-11-16T10:00:00Z] first" }, { type: "text", text: "[2026-11-16T10:01:00Z] second" }] },
      { role: "assistant", content: [{ type: "text", text: "Checking" }, { type: "tool_use", id: "t9", name: "getBalance", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t9", content: "r" }, { type: "text", text: "[2026-11-16T10:02:00Z] third" }] },
    ]);
  });

  it("gives back the thinking of this step's rounds in order, and none before the reminder", () => {
    const converted = toAnthropicRequest(assembledRequest({ stepRounds: [{ callIDs: ["t1"], providerContent: [] }, { callIDs: ["t2", "t3"], providerContent: [{ type: "text", text: "kept out" }, thinking, { type: "redacted_thinking", data: "x" }] }] }));
    expect(converted.messages[1]?.content).toEqual([{ type: "tool_use", id: "t1", name: "getBalance", input: {} }]);
    expect((converted.messages[3]?.content as unknown[]).slice(0, 3)).toEqual([thinking, { type: "redacted_thinking", data: "x" }, { type: "text", text: "Two calls" }]);
    const [, , , ...afterReminder] = assembledRequest().messages;
    const earlier = toAnthropicRequest(assembledRequest({ messages: [{ role: "system", content: "system prompt" }, { role: "assistant", content: null, tool_calls: [{ id: "t0", type: "function", function: { name: "getBalance", arguments: "{}" } }] }, { role: "tool", tool_call_id: "t0", content: "r" }, { role: "user", content: "[2026-11-16T10:01:00Z] next" }, { role: "user", content: "<system-reminder>\nCurrent time: 2026-11-16T10:01:00Z\n</system-reminder>" }, ...afterReminder] }));
    expect(earlier.messages[0]?.content).toEqual([{ type: "tool_use", id: "t0", name: "getBalance", input: {} }]);
  });

  it("refuses this step's rounds when one is missing, extra, not provider content or names other calls", () => {
    const rounds = assembledRequest().stepRounds;
    const [first, second] = rounds;
    for (const stepRounds of [rounds.slice(0, 1), [...rounds, { callIDs: ["t4"], providerContent: [] }], [{ callIDs: ["t1"], providerContent: "text" }, ...rounds.slice(1)], [{ callIDs: ["t9"], providerContent: [] }, ...rounds.slice(1)], [second, first].filter((round) => round !== undefined)]) {
      expect(() => toAnthropicRequest(assembledRequest({ stepRounds }))).toThrow(InfraError);
    }
  });

  it("refuses a request it cannot convert faithfully", () => {
    const [, ...rest] = assembledRequest().messages;
    expect(() => toAnthropicRequest(assembledRequest({ messages: rest }))).toThrow(InfraError);
    expect(() => toAnthropicRequest(assembledRequest({ messages: [{ role: "system", content: "s" }, { role: "system", content: "again" }] }))).toThrow("second system message");
    const linked = assembledRequest({ messages: [{ role: "system", content: "s" }, { role: "user", content: [{ type: "image_url", image_url: { url: "https://example.test/a.png" } }] }] });
    expect(() => toAnthropicRequest(linked)).toThrow("not a base64 data URL");
  });
});
