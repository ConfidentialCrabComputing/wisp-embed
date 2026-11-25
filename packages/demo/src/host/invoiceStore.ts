import { useSyncExternalStore } from "react";
import { money } from "../clientTools.js";
import type { InvoiceStatusFilter, InvoiceSummary } from "../clientTools.js";

export type InvoiceStatus = "overdue" | "due" | "paid" | "draft";

export interface Invoice {
  number: string;
  client: string;
  email: string;
  amount: number;
  issuedOn: string;
  dueOn: string;
  status: InvoiceStatus;
  reminderSentAt?: string;
}

const dayMs = 24 * 60 * 60 * 1000;

function daysFromToday(days: number): string {
  return new Date(Date.now() + days * dayMs).toISOString().slice(0, 10);
}

let invoices: Invoice[] = [
  {
    number: "INV-2041",
    client: "Northwind Studio",
    email: "billing@northwind.example",
    amount: 4200,
    issuedOn: daysFromToday(-54),
    dueOn: daysFromToday(-24),
    status: "overdue",
  },
  {
    number: "INV-2047",
    client: "Halcyon Coffee Roasters",
    email: "accounts@halcyon.example",
    amount: 860,
    issuedOn: daysFromToday(-44),
    dueOn: daysFromToday(-14),
    status: "overdue",
  },
  {
    number: "INV-2052",
    client: "Brightwater Labs",
    email: "ap@brightwater.example",
    amount: 12500,
    issuedOn: daysFromToday(-36),
    dueOn: daysFromToday(-6),
    status: "overdue",
  },
  {
    number: "INV-2055",
    client: "Oak & Ember",
    email: "hello@oakember.example",
    amount: 2150,
    issuedOn: daysFromToday(-9),
    dueOn: daysFromToday(21),
    status: "due",
  },
  {
    number: "INV-2058",
    client: "Mosaic Health",
    email: "finance@mosaichealth.example",
    amount: 7800,
    issuedOn: daysFromToday(-31),
    dueOn: daysFromToday(-1),
    status: "paid",
  },
  {
    number: "INV-2060",
    client: "Pinecrest Hotels",
    email: "payables@pinecrest.example",
    amount: 3400,
    issuedOn: daysFromToday(0),
    dueOn: daysFromToday(30),
    status: "draft",
  },
];

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInvoices(): Invoice[] {
  return useSyncExternalStore(subscribe, () => invoices);
}

export function findInvoice(number: string): Invoice | undefined {
  return invoices.find((invoice) => invoice.number === number);
}

export function markReminderSent(number: string): void {
  invoices = invoices.map((invoice) => {
    if (invoice.number !== number) {
      return invoice;
    }
    return { ...invoice, reminderSentAt: new Date().toISOString() };
  });
  listeners.forEach((listener) => listener());
}

export function daysOverdue(invoice: Invoice): number {
  if (invoice.status !== "overdue") {
    return 0;
  }
  return Math.round((Date.now() - Date.parse(invoice.dueOn)) / dayMs);
}

export function summaries(
  status: InvoiceStatusFilter,
  client: string | undefined,
): InvoiceSummary[] {
  const wanted = (client ?? "").toLowerCase();
  return invoices
    .filter((invoice) => status === "all" || invoice.status === status)
    .filter((invoice) => invoice.client.toLowerCase().includes(wanted))
    .map((invoice) => ({
      number: invoice.number,
      client: invoice.client,
      amount: invoice.amount,
      currency: "EUR",
      dueDate: invoice.dueOn,
      status: invoice.status,
      daysOverdue: daysOverdue(invoice),
    }));
}

export function euros(amount: number): string {
  return money(amount, "EUR");
}
