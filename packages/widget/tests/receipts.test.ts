import type { Message } from "@usewisp/embed-react/conversationStore";
import { beforeEach, expect, it } from "vitest";
import { shownMessages } from "../src/panel/connectedPanel.js";
import { contactMemory, hiddenContact } from "../src/panel/contactMemory.js";
import { callOf, readReceipts, receiptOf, writeReceipts } from "../src/panel/receipts.js";

const card = { title: "Book?", receipt: "Request sent", confirm: "Yes", rows: [{ label: "Service", value: "Balayage" }, { label: "Note", value: "Hi", name: "note", editable: true }] };
const place = { conversationID: "one", callID: "b" };
const call = (callID: string, args: object) => ({ callID, name: "book", arguments: args as Record<string, never> });
const messages: Message[] = [
  { key: "1", role: "user", text: "Tuesday?", images: [], documents: [] },
  { key: "2", role: "tools", text: "", calls: [call("a", { day: "sat" })], outstanding: false },
  { key: "3", role: "tools", text: "thinking</think>We open at 9.", calls: [call("b", { day: "tue" })], outstanding: true },
  { key: "4", role: "assistant", text: "Done." },
];

beforeEach(() => sessionStorage.clear());

it("hides most of a contact", () => {
  expect(["zoe@example.com", "06 12 34 20 11", "+33612342011", "Table 4", ""].map(hiddenContact)).toEqual(["z…@example.com", "06 •• •• 20 11", "+33•••••2011", "T…", ""]);
});

it("remembers the contact per site and forgets it", () => {
  const memory = contactMemory("site");
  memory.write("zoe@example.com");
  expect(memory.read()).toBe("zoe@example.com");
  expect(contactMemory("other").read()).toBe("");
  memory.write("");
  expect(localStorage).toHaveLength(0);
});

it("keeps what was sent in the tab, without the whole contact, and ignores a damaged record", () => {
  const receipt = receiptOf(card, { contact: "zoe@example.com", edits: { note: "Hello" } }, place);
  expect(receipt).toEqual({ ...place, title: "Request sent", rows: [{ label: "Service", value: "Balayage" }, { label: "Note", value: "Hello" }], contact: "z…@example.com" });
  writeReceipts([receipt]);
  expect(readReceipts()).toEqual([receipt]);
  expect(writeReceipts(Array.from({ length: 30 }, () => receipt))).toHaveLength(20);
  for (const damaged of ["{", "3", '[{"title":3}]', "null"]) {
    sessionStorage.setItem("wispReceipts", damaged);
    expect(readReceipts()).toEqual([]);
  }
});

it("finds the call of a card, the newest free one first", () => {
  expect(callOf(messages, "book", { day: "tue" }, new Set())).toBe("b");
  expect(callOf(messages, "book", { day: "tue" }, new Set(["b"]))).toBeUndefined();
  expect(callOf(messages, "other", { day: "tue" }, new Set())).toBeUndefined();
});

it("shows a receipt where its card was, after what the Assistant wrote before it", () => {
  const receipt = receiptOf(card, { contact: "", edits: {} }, place);
  const lost = { ...receipt, callID: "gone" };
  expect(shownMessages(messages, [receipt, lost]).map((message) => message.key)).toEqual(["1", "3", "receipt:b", "4", "receipt:gone"]);
  expect(shownMessages([], [receipt])).toEqual([]);
});
