import { demoUser } from "../demoUser.js";
import { daysOverdue, euros, selectInvoice, useInvoices, useSelectedInvoice } from "./invoiceStore.js";
import type { Invoice } from "./invoiceStore.js";

const navigation = [
  "Overview",
  "Invoices",
  "Clients",
  "Payments",
  "Reports",
  "Settings",
];

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
});

function shortDate(day: string): string {
  return dateFormat.format(new Date(day));
}

function navClass(item: string): string {
  if (item === "Invoices") {
    return "tf-nav-item tf-nav-active";
  }
  return "tf-nav-item";
}

function dueText(invoice: Invoice): string {
  if (invoice.status === "overdue") {
    return `${daysOverdue(invoice)} days overdue`;
  }
  if (invoice.status === "paid") {
    return "Paid";
  }
  if (invoice.status === "draft") {
    return "Not sent yet";
  }
  return `Due ${shortDate(invoice.dueOn)}`;
}

function total(invoices: Invoice[], status: Invoice["status"]): number {
  return invoices
    .filter((invoice) => invoice.status === status)
    .reduce((sum, invoice) => sum + invoice.amount, 0);
}

function rowClass(selected: boolean): string {
  if (selected) {
    return "tf-row tf-row-selected";
  }
  return "tf-row";
}

function InvoiceRow({ invoice, selected }: { invoice: Invoice; selected: boolean }) {
  return (
    <tr className={rowClass(selected)} onClick={() => selectInvoice(invoice.number)}>
      <td className="tf-mono">
        <button type="button" className="tf-row-open" aria-pressed={selected}>
          {invoice.number}
        </button>
      </td>
      <td>
        <div className="tf-client">{invoice.client}</div>
        <div className="tf-muted">{invoice.email}</div>
      </td>
      <td>{shortDate(invoice.issuedOn)}</td>
      <td>{dueText(invoice)}</td>
      <td>
        <span className={`tf-badge tf-badge-${invoice.status}`}>
          {invoice.status}
        </span>
        {invoice.reminderSentAt && (
          <span className="tf-badge tf-badge-reminder">Reminder sent</span>
        )}
      </td>
      <td className="tf-amount">{euros(invoice.amount)}</td>
    </tr>
  );
}

export function TallyfoxApp() {
  const invoices = useInvoices();
  const selected = useSelectedInvoice();
  const kpis = [
    {
      label: "Outstanding",
      value: euros(total(invoices, "overdue") + total(invoices, "due")),
      note: "overdue and due",
    },
    {
      label: "Overdue",
      value: euros(total(invoices, "overdue")),
      note: `${invoices.filter((invoice) => invoice.status === "overdue").length} invoices`,
    },
    {
      label: "Paid in the last 30 days",
      value: euros(total(invoices, "paid")),
      note: "1 invoice",
    },
  ];
  return (
    <div className="tf-shell">
      <aside className="tf-sidebar">
        <div className="tf-logo">
          <span className="tf-logo-mark">T</span>
          Tallyfox
        </div>
        <nav>
          {navigation.map((item) => (
            <div key={item} className={navClass(item)}>
              {item}
            </div>
          ))}
        </nav>
        <div className="tf-demo-note">
          Fictional company for a Wisp Embed demo. Nothing here is real. <a href="/">← All demos</a>
        </div>
      </aside>
      <main className="tf-main">
        <header className="tf-topbar">
          <div className="tf-search">Search invoices, clients…</div>
          <div className="tf-user">
            <div className="tf-user-text">
              <div>{demoUser.fullName}</div>
              <div className="tf-muted">{demoUser.workspaceName}</div>
            </div>
            <span className="tf-avatar">ML</span>
          </div>
        </header>
        <div className="tf-page-head">
          <div>
            <h1>Invoices</h1>
            <p className="tf-muted">
              Track what your clients owe and get paid faster. Click an invoice
              to open it: the assistant sees which one.
            </p>
          </div>
          <button type="button" className="tf-button">
            New invoice
          </button>
        </div>
        <section className="tf-kpis">
          {kpis.map((kpi) => (
            <div key={kpi.label} className="tf-kpi">
              <div className="tf-muted">{kpi.label}</div>
              <div className="tf-kpi-value">{kpi.value}</div>
              <div className="tf-muted">{kpi.note}</div>
            </div>
          ))}
        </section>
        <section className="tf-card">
          <table className="tf-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Client</th>
                <th>Issued</th>
                <th>Due</th>
                <th>Status</th>
                <th className="tf-amount">Amount</th>
              </tr>
            </thead>
            <tbody>
              {invoices.map((invoice) => (
                <InvoiceRow key={invoice.number} invoice={invoice} selected={invoice.number === selected?.number} />
              ))}
            </tbody>
          </table>
        </section>
      </main>
    </div>
  );
}
