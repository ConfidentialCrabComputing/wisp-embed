import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { conversationScope, openEntry, openTitle, sealEntry, sealTitle } from "../src/entryCodec.js";
import type { EntryContent } from "../src/entryCodec.js";
import { entryData } from "../src/recordData.js";
import { assembleRequest } from "../src/requestAssembly.js";
import { createKeyring } from "../src/rootKey.js";
import { sealJSON, StoredDataIntegrityError } from "../src/sealedBox.js";
import { servicePrompt } from "../src/servicePrompt.js";
import { bareTitle, provisionalTitle } from "../src/titles.js";
import { testDocument } from "./helpers/api.js";
import {
  vectorAssistantID,
  vectorConversationID,
  vectorEndUserHash,
  vectorEndUserID,
  vectorOrganizationID,
  vectorRoot,
  vectorSealedEntry,
  vectorSealedTitle,
  vectorSequence,
  vectorTurnID,
} from "./helpers/vectors.js";

const keyring = createKeyring(vectorRoot);
const scope = conversationScope(keyring, { organizationID: vectorOrganizationID, assistantID: vectorAssistantID, endUserID: vectorEndUserID });
const context = { ...scope, conversationID: vectorConversationID, sequence: vectorSequence };
const turnID = vectorTurnID;
const otherConversationID = "b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

describe("the entry codec", () => {
  it("keys a Conversation by the End User hash and key, never by the raw id", () => {
    expect(scope.endUserHash.toString("hex")).toBe(vectorEndUserHash);
    expect(scope.endUserKey).toEqual(keyring.endUserKey(vectorOrganizationID, scope.endUserHash));
    expect(JSON.stringify(scope)).not.toContain(vectorEndUserID);
  });

  it("round-trips every entry kind with its Turn, and the title with its state", () => {
    const entries: EntryContent[] = [
      { kind: "endUserMessage", text: "Hi é" },
      { kind: "assistantMessage", text: "Hello" },
      { kind: "turnFailed", reason: "turnExpired" },
      { kind: "toolCalls", text: "Checking", calls: [{ callID: "c", name: "getBalance", arguments: { currency: "EUR" } }, { callID: "d", name: "x", arguments: {}, problem: "unknownTool" }] },
      { kind: "toolResults", results: [{ callID: "c", outcome: { status: "ok", result: { balance: 42 } } }, { callID: "d", outcome: { status: "error", message: "No" } }] },
    ];
    for (const content of entries) {
      expect(openEntry(context, sealEntry(context, { turnID, content }))).toEqual({ turnID, content });
    }
    for (const title of [{ state: "untitled", title: "" }, { state: "provisional", title: "Payment links" }, { state: "generated", title: "Payment links" }] as const) {
      expect(openTitle(context, sealTitle(context, title))).toEqual(title);
    }
  });

  it("reads frozen entry and title vectors, so their key, associated data and payload stay compatible", () => {
    expect(openEntry(context, Buffer.from(vectorSealedEntry, "hex"))).toEqual({ turnID, content: { kind: "endUserMessage", text: "Hi" } });
    expect(openTitle(context, Buffer.from(vectorSealedTitle, "hex"))).toEqual({ state: "generated", title: "Payment links" });
    expect(() => openTitle({ ...context, conversationID: otherConversationID }, Buffer.from(vectorSealedTitle, "hex"))).toThrow(StoredDataIntegrityError);
  });

  it("refuses an entry read at another position, in another Conversation, for another End User or Assistant, or as a title", () => {
    const sealed = sealEntry(context, { turnID, content: { kind: "endUserMessage", text: "Hi" } });
    const otherUser = conversationScope(keyring, { organizationID: vectorOrganizationID, assistantID: vectorAssistantID, endUserID: "someone-else" });
    for (const elsewhere of [
      { ...context, sequence: 4 },
      { ...context, conversationID: otherConversationID },
      { ...otherUser, conversationID: vectorConversationID, sequence: vectorSequence },
      { ...context, endUserHash: otherUser.endUserHash },
      { ...context, assistantID: "4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d" },
      { ...context, organizationID: "0b9e3c7a-2f4d-4e1b-8a6c-5d7e9f0a1b2c" },
    ]) {
      expect(() => openEntry(elsewhere, sealed)).toThrow(StoredDataIntegrityError);
    }
    expect(() => openTitle(context, sealed)).toThrow(StoredDataIntegrityError);
    expect(() => openEntry(context, sealTitle(context, { state: "generated", title: "Hi" }))).toThrow(StoredDataIntegrityError);
  });

  it("refuses an authentic entry whose content is not a known entry", () => {
    const valid = { turnID, content: { kind: "endUserMessage", text: "x" } };
    expect(openEntry(context, sealJSON(scope.endUserKey, valid, entryData(context)))).toEqual(valid);
    for (const invalid of [{ turnID, content: { kind: "toolCall", text: "x" } }, { content: { kind: "endUserMessage", text: "x" } }, { turnID: "t", content: { kind: "turnFailed", reason: "other" } }]) {
      expect(() => openEntry(context, sealJSON(scope.endUserKey, invalid, entryData(context)))).toThrow(StoredDataIntegrityError);
    }
  });
});

describe("request assembly", () => {
  it("puts the service's instructions with the template, the variables, the completed exchanges and the new message in order", () => {
    const document = testDocument() as Parameters<typeof assembleRequest>[0];
    const entry = (sequence: number, turnID: string, content: EntryContent) => ({ sequence, turnID, createdAt: "", content });
    const history = [
      entry(1, "t1", { kind: "endUserMessage", text: "first" }),
      entry(2, "t1", { kind: "assistantMessage", text: "answer" }),
      entry(3, "t2", { kind: "endUserMessage", text: "failed question" }),
      entry(4, "t2", { kind: "turnFailed", reason: "modelFailed" }),
      entry(5, "t3", { kind: "endUserMessage", text: "next" }),
    ];
    expect(assembleRequest(document, { plan: "pro" }, history, "t3")).toEqual([
      { role: "system", content: `${servicePrompt}\n\nYou help the user of the {{plan}} plan.` },
      { role: "system", content: 'Prompt Variables of this conversation, as JSON: {"plan":"pro"}' },
      { role: "user", content: "first" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "next" },
    ]);
  });

  it("sends the service's instructions word for word as the prompt the catalogue models were evaluated with", () => {
    expect(servicePrompt).toBe(readFileSync(fileURLToPath(new URL("../../../evals/chat/prompts/service.md", import.meta.url)), "utf8").trim());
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
