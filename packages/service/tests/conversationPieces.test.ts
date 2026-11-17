import { describe, expect, it } from "vitest";
import { decodeEntry, decodeTitle, encodeEntry, encodeTitle } from "../src/entryCodec.js";
import type { EntryContent } from "../src/entryCodec.js";
import { assembleRequest } from "../src/requestAssembly.js";
import { bareTitle, provisionalTitle } from "../src/titles.js";
import { testDocument } from "./helpers/api.js";

const context = { organizationID: "o", assistantID: "a", endUserID: "u", conversationID: "c", sequence: 1 };

describe("the entry codec", () => {
  it("round-trips every entry kind and the title through bytes", () => {
    const entries: EntryContent[] = [
      { kind: "endUserMessage", text: "Hi é" },
      { kind: "assistantMessage", text: "Hello" },
      { kind: "turnFailed", reason: "turnExpired" },
    ];
    for (const entry of entries) {
      const encoded = encodeEntry(context, entry);
      expect(Buffer.isBuffer(encoded.content)).toBe(true);
      expect(decodeEntry(context, encoded.kind, encoded.content)).toEqual(entry);
    }
    expect(decodeTitle(context, encodeTitle(context, "Payment links"))).toBe("Payment links");
    expect(() => decodeEntry(context, "turnFailed", Buffer.from('{"reason":"other"}'))).toThrow();
  });
});

describe("request assembly", () => {
  it("puts the template, the variables, the completed exchanges and the new message in order", () => {
    const document = testDocument() as Parameters<typeof assembleRequest>[0];
    const entry = (sequence: number, turnID: string, content: EntryContent) => ({ sequence, turnID, createdAt: "", content });
    const history = [
      entry(1, "t1", { kind: "endUserMessage", text: "first" }),
      entry(2, "t1", { kind: "assistantMessage", text: "answer" }),
      entry(3, "t2", { kind: "endUserMessage", text: "failed question" }),
      entry(4, "t2", { kind: "turnFailed", reason: "modelFailed" }),
    ];
    expect(assembleRequest(document, { plan: "pro" }, history, "next")).toEqual([
      { role: "system", content: "You help the user of the {{plan}} plan." },
      { role: "system", content: 'Prompt Variables of this conversation, as JSON: {"plan":"pro"}' },
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "next" },
    ]);
  });
});

describe("generated titles", () => {
  it("keep the first line without quotes or trailing punctuation, at most 80 characters", () => {
    expect(bareTitle('  "Refund for Northwind."  \nextra')).toBe("Refund for Northwind");
    expect(bareTitle("«Remboursement»")).toBe("Remboursement");
    expect(bareTitle("x".repeat(100))).toHaveLength(80);
    expect(bareTitle("")).toBe("");
    expect(bareTitle(`${"x".repeat(79)}😀 tail`)).toBe(`${"x".repeat(79)}😀`);
    expect(provisionalTitle(`  ${"a".repeat(59)}😀 more\nsecond line`)).toBe(`${"a".repeat(59)}😀`);
  });
});
