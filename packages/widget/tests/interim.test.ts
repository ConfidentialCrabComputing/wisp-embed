import { expect, it } from "vitest";
import { isAnnouncement } from "../src/shared/interim.js";
import { shownMessages } from "../src/panel/connectedPanel.js";

it("keeps what was really said before a tool, and drops what only announces it", () => {
  const warning = "Never give her ibuprofen: it can kill a cat. Let me check the free slots.";
  expect(isAnnouncement("Let me check the free slots for Monday.")).toBe(true);
  expect(isAnnouncement(warning)).toBe(false);
  const before = (text: string) => ({ key: text, role: "tools" as const, text, calls: [] });
  const messages = [{ key: "q", role: "user" as const, text: "Can I?" }, before(warning), before("Here are three times."), { key: "a", role: "assistant" as const, text: "Which one?" }];
  expect(shownMessages(messages as Parameters<typeof shownMessages>[0], []).map((message) => message.key)).toEqual(["q", warning, "a"]);
});

it("shows a question once when the Assistant asks it before and after the choices", () => {
  const told = { key: "told", role: "tools" as const, text: "Happy to help. What are you **looking for**?", calls: [] };
  const messages = (last: string) => [{ key: "q", role: "user" as const, text: "What are you looking for?" }, told, { key: "a", role: "assistant" as const, text: last }] as Parameters<typeof shownMessages>[0];
  expect(shownMessages(messages("What are you looking for?"), []).map((message) => message.key)).toEqual(["q", "told"]);
  expect(shownMessages(messages("Which camera do you have?"), []).map((message) => message.key)).toEqual(["q", "told", "a"]);
  expect(shownMessages([{ key: "q", role: "user", text: "Yes." }, { key: "a", role: "assistant", text: "Yes." }] as Parameters<typeof shownMessages>[0], [])).toHaveLength(2);
});
