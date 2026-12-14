import { demoUser } from "../demoUser.js";
import { homeURL } from "../site.js";
import { daysOverdue, euros, selectInvoice, useInvoices, useSelectedInvoice } from "./invoiceStore.js";
import type { Invoice } from "./invoiceStore.js";

/* Each item's icon is the outline of a 16px glyph, drawn as one path. */
const navigation = [
  {
    label: "Overview",
    icon: "M2.67 2H6a.67.67 0 0 1 .67.67v4.66A.67.67 0 0 1 6 8H2.67A.67.67 0 0 1 2 7.33V2.67A.67.67 0 0 1 2.67 2ZM10 2h3.33a.67.67 0 0 1 .67.67v2a.67.67 0 0 1-.67.66H10a.67.67 0 0 1-.67-.66v-2A.67.67 0 0 1 10 2ZM10 8h3.33a.67.67 0 0 1 .67.67v4.66a.67.67 0 0 1-.67.67H10a.67.67 0 0 1-.67-.67V8.67A.67.67 0 0 1 10 8ZM2.67 10.67H6a.67.67 0 0 1 .67.66v2A.67.67 0 0 1 6 14H2.67A.67.67 0 0 1 2 13.33v-2a.67.67 0 0 1 .67-.66Z",
  },
  {
    label: "Invoices",
    icon: "M10 1.33H4a1.33 1.33 0 0 0-1.33 1.34v10.66A1.33 1.33 0 0 0 4 14.67h8a1.33 1.33 0 0 0 1.33-1.34V4.67L10 1.33ZM9.33 1.33V4a1.33 1.33 0 0 0 1.34 1.33h2.66M10.67 8.67H5.33M10.67 11.33H5.33M6.67 6H5.33",
  },
  {
    label: "Clients",
    icon: "M10.67 14v-1.33A2.67 2.67 0 0 0 8 10H4a2.67 2.67 0 0 0-2.67 2.67V14M8.67 4.67a2.67 2.67 0 1 1-5.34 0 2.67 2.67 0 0 1 5.34 0ZM14.67 14v-1.33a2.67 2.67 0 0 0-2-2.58M10.67 2.09a2.67 2.67 0 0 1 0 5.16",
  },
  {
    label: "Payments",
    icon: "M2.67 3.33h10.66c.74 0 1.34.6 1.34 1.34v6.66c0 .74-.6 1.34-1.34 1.34H2.67c-.74 0-1.34-.6-1.34-1.34V4.67c0-.74.6-1.34 1.34-1.34ZM1.33 6.67h13.34",
  },
  {
    label: "Reports",
    icon: "M12 13.33V2.67M8 13.33V6.67M4 13.33v-2.66",
  },
  {
    label: "Settings",
    icon: "M2.67 14V9.33M2.67 6.67V2M8 14V8M8 5.33V2M13.33 14v-3.33M13.33 8V2M1.33 9.33H4M6.67 5.33h2.66M12 10.67h2.67",
  },
];

const searchIcon = "M11.88 6.88a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM13.13 13.13l-2.69-2.69";
const plusIcon = "M3.13 7.5h8.74M7.5 3.13v8.74";

function Icon({ path, size }: { path: string; size: number }) {
  return (
    <svg className="tf-icon" width={size} height={size} viewBox={`0 0 ${size} ${size}`} fill="none" stroke="currentColor" strokeWidth={size / 12} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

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

function dueClass(invoice: Invoice): string | undefined {
  if (invoice.status === "overdue") {
    return "tf-overdue";
  }
  return undefined;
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
      <td className={dueClass(invoice)}>{dueText(invoice)}</td>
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
      noteClass: "tf-muted",
    },
    {
      label: "Overdue",
      value: euros(total(invoices, "overdue")),
      note: `${invoices.filter((invoice) => invoice.status === "overdue").length} invoices`,
      noteClass: "tf-muted tf-kpi-alert",
    },
    {
      label: "Paid in the last 30 days",
      value: euros(total(invoices, "paid")),
      note: "1 invoice",
      noteClass: "tf-muted",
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
            <div key={item.label} className={navClass(item.label)}>
              <Icon path={item.icon} size={16} />
              {item.label}
            </div>
          ))}
        </nav>
        <div className="tf-demo-note">
          <span>Fictional company for a Wisp Embed demo. Nothing here is real.</span>
          <a href={homeURL}>← All demos</a>
        </div>
      </aside>
      <main className="tf-main">
        <header className="tf-topbar">
          <div className="tf-search">
            <Icon path={searchIcon} size={15} />
            Search invoices, clients…
          </div>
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
            <Icon path={plusIcon} size={15} />
            New invoice
          </button>
        </div>
        <section className="tf-kpis">
          {kpis.map((kpi) => (
            <div key={kpi.label} className="tf-kpi">
              <div className="tf-muted">{kpi.label}</div>
              <div className="tf-kpi-value">{kpi.value}</div>
              <div className={kpi.noteClass}>{kpi.note}</div>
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
