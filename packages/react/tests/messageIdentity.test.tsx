import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { entry, json, record, sse, started } from "../../sdk/tests/helpers/scripted.js";
import { useConversation } from "../src/useConversation.js";
import { fakeService, gate, providerFor } from "./helpers.js";

const existingID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const otherClientMessageID = "00000000-0000-4000-8000-000000000009";
const earlier = [entry(1, "t0", { kind: "endUserMessage", text: "Before", messageID: otherClientMessageID }), entry(2, "t0", { kind: "assistantMessage", text: "Earlier answer", messageID: otherClientMessageID })];

describe("the identity of a message", () => {
  it("keeps the object of every unchanged message when the stored history replaces the messages, and gives a changed one a new object", async () => {
    const service = fakeService();
    service.reads.push(() => json(record(earlier)));
    service.turns.push(() => sse([started("t1"), { kind: "text.delta", text: "Hello" }, { kind: "turn.completed" }]));
    const stored = () =>
      json(
        record([
          ...earlier,
          entry(3, "t1", { kind: "endUserMessage", text: "Hi", messageID: service.messageIDs[0] }),
          entry(4, "t1", { kind: "assistantMessage", text: "Hello", messageID: service.messageIDs[0] }),
        ]),
      );
    const reconciling = gate();
    service.reads.push(async () => {
      await reconciling.opened;
      return stored();
    }, stored);
    const { result } = renderHook(() => useConversation(), { wrapper: providerFor(service) });
    act(() => {
      result.current.startSession({ conversationID: existingID });
    });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    const [question, answer] = result.current.messages;
    await act(async () => {
      await result.current.sendUserMessage("Hi");
    });
    const live = result.current.messages.slice(2);
    expect(live.map((message) => message.messageID)).toEqual([undefined, undefined]);
    reconciling.open();
    await waitFor(() => expect(result.current.messages.every((message) => message.messageID !== undefined)).toBe(true));
    const shown = result.current.messages;
    expect(shown).toHaveLength(4);
    expect([shown[0] === question, shown[1] === answer]).toEqual([true, true]);
    expect([shown[2] === live[0], shown[3] === live[1]]).toEqual([false, false]);
    expect(shown.slice(2).map((message) => [message.key, message.text])).toEqual([
      ["local:1", "Hi"],
      ["local:1:answer", "Hello"],
    ]);
  });
});
