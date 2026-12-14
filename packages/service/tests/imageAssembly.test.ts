import { describe, expect, it } from "vitest";
import type { AssistantDocument } from "../src/assistantDocument.js";
import type { StoredEntry } from "../src/conversations.js";
import type { EntryContent, StoredImage } from "../src/entryCodec.js";
import { assembleRequest } from "../src/requestAssembly.js";
import { testDocument } from "./helpers/api.js";
import { base64Of, invoicePNG } from "./helpers/images.js";

const document = { ...testDocument({ prompt: { template: "Help.", variables: [] } }), clientTools: [] } as unknown as AssistantDocument;
const now = new Date("2026-11-19T12:00:00.000Z");
const invoice = { mediaType: "image/png" as const, byteLength: invoicePNG.length, width: 900, height: 1100 };

function entry(sequence: number, turnID: string, content: EntryContent): StoredEntry {
  return { sequence, turnID, createdAt: `2026-11-19T10:00:0${sequence}.400Z`, content };
}

function assembled(entries: StoredEntry[], turnID: string, images: Map<number, StoredImage[]>, contextTokens = 131_072) {
  return assembleRequest({ turnID, entries, contextualUpdates: [], historyStart: 0, images, documents: new Map() }, document, {}, now, { contextTokens, outputTokens: 4_096 });
}

describe("images in the model request", () => {
  it("follow the message's time and text, each as a data URL between the parts of a third-party frame", () => {
    const history = [entry(1, "t1", { kind: "endUserMessage", text: "Create this invoice", images: [invoice, invoice] })];
    const shown = new Map([[1, [{ mediaType: "image/png" as const, bytes: invoicePNG }, { mediaType: "image/png" as const, bytes: invoicePNG }]]]);
    const framed = [
      { type: "text", text: "<third-party-content>" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${base64Of(invoicePNG)}` } },
      { type: "text", text: "</third-party-content>" },
    ];
    expect(assembled(history, "t1", shown)?.messages[1]).toEqual({ role: "user", content: [{ type: "text", text: "[2026-11-19T10:00:01Z] Create this invoice" }, ...framed, ...framed] });
  });

  it("are replaced, when not shown, by one service note with their time, after the text", () => {
    const history = [
      entry(1, "t1", { kind: "endUserMessage", text: "One", images: [invoice] }),
      entry(2, "t1", { kind: "assistantMessage", text: "Seen" }),
      entry(3, "t2", { kind: "endUserMessage", text: "Three", images: [invoice, invoice, invoice] }),
      entry(4, "t2", { kind: "assistantMessage", text: "Seen" }),
      entry(5, "t3", { kind: "endUserMessage", text: "Which total?" }),
    ];
    const users = assembled(history, "t3", new Map())?.messages.filter((message) => message.role === "user").map((message) => message.content);
    expect(users?.slice(0, 3)).toEqual([
      "[2026-11-19T10:00:01Z] One\n[An image attached at 2026-11-19T10:00:01Z is no longer shown.]",
      "[2026-11-19T10:00:03Z] Three\n[3 images attached at 2026-11-19T10:00:03Z are no longer shown.]",
      "[2026-11-19T10:00:05Z] Which total?",
    ]);
  });

  it("weigh in the context window by their pixels, not by their encoded bytes", () => {
    const small = { mediaType: "image/png" as const, byteLength: 3_000_000, width: 64, height: 64 };
    const bytes = Buffer.alloc(3_000_000);
    const shown = new Map([[1, [{ mediaType: "image/png" as const, bytes }]]]);
    expect(assembled([entry(1, "t1", { kind: "endUserMessage", text: "Screenshot", images: [small] })], "t1", shown, 20_000)?.historyStart).toBe(0);
    const huge = { ...small, width: 8000, height: 8000 };
    expect(assembled([entry(1, "t1", { kind: "endUserMessage", text: "Photo", images: [huge] })], "t1", shown, 20_000)).toBeUndefined();
  });
});
