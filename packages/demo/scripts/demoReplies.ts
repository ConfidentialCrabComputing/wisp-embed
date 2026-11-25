import { money } from "../src/clientTools.js";
import type {
  InvoiceStatusFilter,
  InvoiceSummary,
  ReminderReceipt,
} from "../src/clientTools.js";

export interface Passage {
  label: string;
  text: string;
}

const reminderPattern =
  /\b(send|email)\b.*\breminder\b|\bremind\b|\bnudge\b|\bchase\b/i;
const invoicePattern =
  /\b(overdue|unpaid|outstanding|owes?|owed|my invoices|which invoices|paid invoices|drafts?)\b/i;
const greetingPattern =
  /^\s*(hi|hello|hey|good (morning|afternoon|evening))\b|what can you do|who are you/i;
const invoiceNumberPattern = /\bINV-?\s?(\d{4})\b/i;
const pagePattern =
  /\b(this|that) (invoice|client|one)\b|\bI'?m (viewing|looking at)\b|\bI (opened|have open)\b/i;
const maxAnswerCharacters = 620;

export function wantsReminder(question: string): boolean {
  return reminderPattern.test(question);
}

export function wantsInvoices(question: string): boolean {
  return invoicePattern.test(question);
}

export function isGreeting(question: string): boolean {
  return greetingPattern.test(question);
}

export function invoiceNumberIn(question: string): string | undefined {
  const match = invoiceNumberPattern.exec(question);
  if (!match) {
    return undefined;
  }
  return `INV-${match[1]}`;
}

export function refersToPage(question: string): boolean {
  return pagePattern.test(question);
}

export function viewedAnswer(viewed: string): string {
  const answer = viewed.replace(/^The user opened/, "You're viewing");
  if (/overdue by/.test(viewed)) {
    return `${answer} Want me to send them a payment reminder?`;
  }
  return answer;
}

export function imagesReceived(count: number): string {
  if (count === 1) {
    return "I received your image, and it's stored encrypted with this conversation. The scripted demo model can't see pictures, so I won't guess what's on it. With the real model (pnpm demo --real-model), the assistant reads it.";
  }
  return `I received your ${count} images, and they're stored encrypted with this conversation. The scripted demo model can't see pictures, so I won't guess what's on them. With the real model (pnpm demo --real-model), the assistant reads them.`;
}

export function statusAskedIn(question: string): InvoiceStatusFilter {
  if (/\bpaid\b/i.test(question)) {
    return "paid";
  }
  if (/\bdrafts?\b/i.test(question)) {
    return "draft";
  }
  if (/\b(all|every) invoices?\b/i.test(question)) {
    return "all";
  }
  return "overdue";
}

export function greeting(firstName: string): string {
  return [
    `Hi ${firstName}! I'm the Tallyfox assistant. I can help you with:`,
    "- **Your invoices**: what's overdue, paid or still in draft",
    "- **Payment reminders**: I prepare them, you approve each one",
    "- **How Tallyfox works**: payments, VAT, plans and billing, straight from the help center",
    "What would you like to look at?",
  ].join("\n");
}

export const fallback =
  "I couldn't find that in the Tallyfox help center, and I'd rather not guess. I can look up your invoices, prepare payment reminders, or answer questions about payments, VAT and your plan.";

function sentencesWithin(text: string, limit: number): string {
  const sentences = text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z"“])/);
  const kept: string[] = [];
  for (const sentence of sentences) {
    if (kept.length > 0 && kept.join(" ").length + sentence.length > limit) {
      break;
    }
    kept.push(sentence);
  }
  return kept.join(" ");
}

export function groundedAnswer(passage: Passage): string {
  const [fileName = "", ...headings] = passage.label.split(" > ");
  const body = passage.text
    .split("\n")
    .filter((line) => !line.startsWith("#"))
    .join(" ");
  return [
    `Here's what the Tallyfox help center says:`,
    sentencesWithin(body, maxAnswerCharacters),
    `Source: ${headings.join(" › ")} (${fileName})`,
  ].join("\n\n");
}

export function invoiceList(
  status: InvoiceStatusFilter,
  invoices: InvoiceSummary[],
): string {
  if (invoices.length === 0) {
    return `You have no ${status} invoices right now.`;
  }
  const total = invoices.reduce((sum, invoice) => sum + invoice.amount, 0);
  const currency = invoices[0]?.currency ?? "EUR";
  const lines = invoices.map((invoice) => {
    let detail = `due ${invoice.dueDate}`;
    if (invoice.daysOverdue > 0) {
      detail = `${invoice.daysOverdue} days overdue`;
    }
    return `- **${invoice.number}** · ${invoice.client} · ${money(invoice.amount, invoice.currency)} · ${detail}`;
  });
  const answer = [
    `You have ${invoices.length} ${status} invoices, ${money(total, currency)} in total:`,
    ...lines,
  ];
  const oldest = mostOverdue(invoices);
  if (status === "overdue" && oldest) {
    answer.push(
      `The oldest is **${oldest.number}** from ${oldest.client}. Want me to send them a payment reminder?`,
    );
  }
  return answer.join("\n");
}

export function mostOverdue(
  invoices: InvoiceSummary[],
): InvoiceSummary | undefined {
  return invoices
    .filter((invoice) => invoice.daysOverdue > 0)
    .sort((first, second) => second.daysOverdue - first.daysOverdue)[0];
}

export function reminderSent(receipt: ReminderReceipt): string {
  return `Done. I emailed a payment reminder for **${receipt.invoiceNumber}** (${money(receipt.amount, receipt.currency)}) to ${receipt.sentTo}. The invoice now shows "Reminder sent" in your list.`;
}

export function reminderDeclined(invoiceNumber: string): string {
  return `No problem, I didn't send anything for **${invoiceNumber}**. If you'd rather wait, Tallyfox's automatic reminders still go out 3, 7 and 14 days after the due date unless you switched them off.`;
}

export function reminderFailed(invoiceNumber: string, message: string): string {
  return `I couldn't send the reminder for **${invoiceNumber}**: ${message}`;
}

export function reminderUnknown(invoiceNumber: string): string {
  return `I'm not sure whether the reminder for **${invoiceNumber}** went out. Check the invoice's activity before sending another one.`;
}

export const nothingOverdue =
  "Good news: none of your invoices is overdue, so there's nobody to remind.";

export function titleOf(question: string, answer: string): string {
  const source = /^Source: (.+) \(/m.exec(answer);
  const invoiceNumber = invoiceNumberIn(answer);
  if (wantsReminder(question) && invoiceNumber) {
    return `Payment reminder for ${invoiceNumber}`;
  }
  if (wantsInvoices(question)) {
    const status = statusAskedIn(question);
    return `${status.charAt(0).toUpperCase()}${status.slice(1)} invoices review`;
  }
  if (source?.[1]) {
    return source[1].split(" › ").at(-1) ?? source[1];
  }
  if (isGreeting(question)) {
    return "Getting started";
  }
  return question
    .split(/\s+/)
    .slice(0, 6)
    .join(" ")
    .replace(/[?.!]+$/, "");
}
