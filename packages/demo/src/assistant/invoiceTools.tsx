import { useConversationClientTool } from "@wisp-embed/react/useConversationClientTool";
import { ToolDeclined } from "@wisp-embed/sdk/toolRound";
import { findInvoicesTool, invoiceStatuses, sendPaymentReminderTool } from "../clientTools.js";
import type { InvoiceStatusFilter, ReminderReceipt } from "../clientTools.js";
import { findInvoice, markReminderSent, summaries } from "../host/invoiceStore.js";
import { askConfirmation } from "./confirmations.js";

function statusFilter(value: unknown): InvoiceStatusFilter {
  const found = invoiceStatuses.find((status) => status === value);
  return found ?? "all";
}

export function InvoiceTools() {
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
