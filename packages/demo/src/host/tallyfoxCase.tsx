/* What Tallyfox gives the chat widget: its tool handlers, how their calls look, the page context and the texts. */
import type { ToolCard } from "@usewisp/embed-react/conversationStore";
import { useConversationClientTool } from "@usewisp/embed-react/useConversationClientTool";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { askConfirmation } from "../assistant/confirmations.js";
import type { CardView, WidgetCase } from "../assistant/widgetCase.js";
import { findInvoicesTool, invoiceStatuses, sendPaymentReminderTool } from "../clientTools.js";
import type { InvoiceStatusFilter, ReminderReceipt } from "../clientTools.js";
import { daysOverdue, euros, findInvoice, invoiceContext, markReminderSent, summaries, useSelectedInvoice } from "./invoiceStore.js";

function statusFilter(value: unknown): InvoiceStatusFilter {
  const found = invoiceStatuses.find((status) => status === value);
  return found ?? "all";
}

function InvoiceTools(): null {
  useConversationClientTool(findInvoicesTool, (args) => {
    let client: string | undefined;
    if (typeof args.client === "string") {
      client = args.client;
    }
    return { invoices: summaries(statusFilter(args.status), client) };
  });
  useConversationClientTool(sendPaymentReminderTool, async (args, { signal }): Promise<ReminderReceipt> => {
    const invoiceNumber = String(args.invoiceNumber);
    const invoice = findInvoice(invoiceNumber);
    if (!invoice) {
      throw new Error(`There is no invoice ${invoiceNumber} in this workspace.`);
    }
    if (invoice.status === "paid" || invoice.status === "draft") {
      throw new Error(`${invoiceNumber} is ${invoice.status}, so it needs no reminder.`);
    }
    const approved = await askConfirmation(invoiceNumber, signal);
    if (!approved) {
      throw new ToolDeclined();
    }
    markReminderSent(invoiceNumber);
    return { invoiceNumber, sentTo: invoice.email, amount: invoice.amount, currency: "EUR" };
  });
  return null;
}

function lookupView(card: ToolCard): CardView {
  const status = String(card.arguments.status ?? "all");
  let detail = `Reading your ${status} invoices…`;
  if (card.outcome?.status === "ok") {
    const found = (card.outcome.result as { invoices?: unknown[] }).invoices?.length ?? 0;
    detail = `${found} ${status} invoices read from this page`;
  }
  return { title: "Looked up invoices", detail };
}

function reminderView(card: ToolCard): CardView {
  const invoiceNumber = String(card.arguments.invoiceNumber ?? "");
  const view: CardView = { title: "Payment reminder", detail: `Waiting for ${invoiceNumber}…` };
  const invoice = findInvoice(invoiceNumber);
  if (invoice) {
    view.confirmation = {
      key: invoiceNumber,
      title: "Send a payment reminder?",
      rows: [
        ["Invoice", invoice.number],
        ["Client", invoice.client],
        ["Amount", euros(invoice.amount)],
        ["Overdue", `${daysOverdue(invoice)} days`],
        ["To", invoice.email],
      ],
      action: "Send reminder",
    };
  }
  if (card.outcome?.status === "ok") {
    const receipt = card.outcome.result as unknown as ReminderReceipt;
    view.title = "Reminder sent";
    view.detail = `${receipt.invoiceNumber} · emailed to ${receipt.sentTo}`;
  }
  if (card.outcome?.status === "declined") {
    view.title = "Reminder declined";
    view.detail = `${invoiceNumber} · nothing was sent`;
  }
  return view;
}

const suggestions = ["What's overdue right now?", "Remind the client with the oldest overdue invoice", "How do I invoice an EU business without VAT?", "Can my clients pay by card?"];

export const tallyfoxCase: WidgetCase = {
  product: "Tallyfox",
  title: "Tallyfox Assistant",
  welcomeTitle: "How can I help with your invoices?",
  welcomeText: "I can read your invoices on this page, prepare payment reminders you approve, and answer from the Tallyfox help center.",
  placeholder: "Ask about invoices, payments, VAT…",
  Tools: InvoiceTools,
  useShared: () => {
    const invoice = useSelectedInvoice();
    if (!invoice) {
      return undefined;
    }
    return { text: invoiceContext(invoice), label: `Viewing ${invoice.number}` };
  },
  suggestions: (sharing) => {
    if (sharing) {
      return ["What about the invoice I'm viewing?", "Remind this client", ...suggestions.slice(0, 2)];
    }
    return suggestions;
  },
  describe: (card) => {
    if (card.name === findInvoicesTool) {
      return lookupView(card);
    }
    if (card.name === sendPaymentReminderTool) {
      return reminderView(card);
    }
    return undefined;
  },
};
