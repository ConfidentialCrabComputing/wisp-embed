export const findInvoicesTool = "findInvoices";

export const sendPaymentReminderTool = "sendPaymentReminder";

export const invoiceStatuses = ["overdue", "due", "paid", "draft", "all"] as const;

export type InvoiceStatusFilter = (typeof invoiceStatuses)[number];

export const clientToolDefinitions = [
  {
    name: findInvoicesTool,
    description:
      'Reads the invoices of the signed-in Tallyfox workspace, as shown on the page the user has open. Returns {"invoices": [{"number", "client", "amount", "currency", "dueDate", "status", "daysOverdue"}]}, amounts in euros. Call it before any answer about invoices, clients, amounts or what is overdue.',
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: [...invoiceStatuses],
          description: '"overdue": past the due date and unpaid. "due": sent, not yet due. "paid". "draft": not sent yet. "all": every invoice.',
        },
        client: { type: "string", maxLength: 80, description: "Part of a client name, only when the user names a client." },
      },
      required: ["status"],
      additionalProperties: false,
    },
    timeoutSeconds: 15,
  },
  {
    name: sendPaymentReminderTool,
    description:
      'Emails a payment reminder for one overdue or due invoice to the client\'s billing address. The user sees a confirmation card and approves or declines it. Returns {"invoiceNumber", "sentTo", "amount", "currency"} with status "ok" when sent; status "declined" means the user refused and nothing was sent.',
    parameters: {
      type: "object",
      properties: {
        invoiceNumber: { type: "string", pattern: "^INV-[0-9]{4}$", description: 'The invoice number exactly as findInvoices returns it, such as "INV-2041".' },
      },
      required: ["invoiceNumber"],
      additionalProperties: false,
    },
    timeoutSeconds: 120,
  },
];

export interface InvoiceSummary {
  number: string;
  client: string;
  amount: number;
  currency: string;
  dueDate: string;
  status: string;
  daysOverdue: number;
}

export interface ReminderReceipt {
  invoiceNumber: string;
  sentTo: string;
  amount: number;
  currency: string;
}

export function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(
    amount,
  );
}
