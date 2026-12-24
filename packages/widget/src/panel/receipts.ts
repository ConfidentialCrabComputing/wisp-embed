import type { Message } from "@usewisp/embed-react/conversationStore";
import type { ToolCardContent, ToolEdits } from "../shared/messages.js";
import { tabMemory } from "../shared/tabMemory.js";
import { hiddenContact } from "./contactMemory.js";

const maxReceipts = 20;
const receiptsKey = "wispReceipts";

/** What a confirmed card sent, kept in this tab and shown where the card was. The model never gets it. */
export interface Receipt {
  conversationID: string;
  callID: string;
  title: string;
  rows: { label: string; value: string }[];
  contact: string;
}

function hasTexts(value: unknown, names: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && names.every((name) => typeof (value as Record<string, unknown>)[name] === "string");
}

function isReceipt(value: unknown): value is Receipt {
  return hasTexts(value, ["conversationID", "callID", "title", "contact"]) && Array.isArray(value.rows) && value.rows.every((row) => hasTexts(row, ["label", "value"]));
}

export function receiptOf(card: ToolCardContent, sent: { contact: string; edits: ToolEdits }, place: Pick<Receipt, "conversationID" | "callID">): Receipt {
  const rows = card.rows.map(({ label, name, value }) => ({ label, value: sent.edits[name ?? ""] ?? value }));
  return { ...place, title: card.receipt ?? card.title, rows, contact: hiddenContact(sent.contact) };
}

export function readReceipts(): Receipt[] {
  try {
    const kept: unknown = JSON.parse(tabMemory.read(receiptsKey) ?? "[]");
    return [kept].flat().filter(isReceipt);
  } catch {
    return [];
  }
}

export function writeReceipts(receipts: Receipt[]): Receipt[] {
  const kept = receipts.slice(-maxReceipts);
  tabMemory.write(receiptsKey, JSON.stringify(kept));
  return kept;
}

/** The call of the Conversation that a card stands for: the last one with this tool and these arguments that no other card has taken. */
export function callOf(messages: readonly Message[], name: string, args: Record<string, unknown>, taken: ReadonlySet<string>): string | undefined {
  const written = JSON.stringify(args);
  const calls = messages.flatMap((message) => {
    if (message.role === "tools") {
      return message.calls;
    }
    return [];
  });
  return calls.findLast((call) => call.name === name && !taken.has(call.callID) && JSON.stringify(call.arguments) === written)?.callID;
}
