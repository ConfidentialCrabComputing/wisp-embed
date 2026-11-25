import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { ToolCard } from "@wisp-embed/react/conversationStore";
import type { ToolOutcome } from "@wisp-embed/protocol/toolResult";
import { findInvoicesTool, sendPaymentReminderTool } from "../clientTools.js";
import type { ReminderReceipt } from "../clientTools.js";
import { daysOverdue, euros, findInvoice } from "../host/invoiceStore.js";
import { usePendingConfirmation } from "./confirmations.js";

const uncertainLabels: Record<string, string> = {
  cancelled: "Cancelled before it finished",
  timed_out: "Timed out: outcome unknown",
  interrupted: "Interrupted: outcome unknown",
};

function outcomeTone(outcome: ToolOutcome | undefined): string {
  if (!outcome) {
    return "running";
  }
  return outcome.status;
}

function failureText(outcome: ToolOutcome | undefined): string {
  if (!outcome || outcome.status === "ok") {
    return "";
  }
  if (outcome.status === "error") {
    return outcome.message;
  }
  return uncertainLabels[outcome.status] ?? outcome.message;
}

function CardFrame({
  tone,
  title,
  detail,
  children,
}: {
  tone: string;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className={`wisp-tool wisp-tool-${tone}`}>
      <div className="wisp-tool-head">
        <span className="wisp-tool-dot" />
        <span className="wisp-tool-title">{title}</span>
        <span className="wisp-tool-runs">
          ran in your browser
        </span>
      </div>
      <div className="wisp-tool-detail">{detail}</div>
      {children}
    </div>
  );
}

function LookupCard({ card }: { card: ToolCard }) {
  const status = String(card.arguments.status ?? "all");
  let detail = `Reading your ${status} invoices…`;
  if (card.outcome?.status === "ok") {
    const found =
      (card.outcome.result as { invoices?: unknown[] }).invoices?.length ?? 0;
    detail = `${found} ${status} invoices read from this page`;
  }
  if (card.outcome && card.outcome.status !== "ok") {
    detail = failureText(card.outcome);
  }
  return (
    <CardFrame
      tone={outcomeTone(card.outcome)}
      title="Looked up invoices"
      detail={detail}
    />
  );
}

function ConfirmationCard({
  invoiceNumber,
  approve,
  decline,
}: {
  invoiceNumber: string;
  approve: () => void;
  decline: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const invoice = findInvoice(invoiceNumber);
  useEffect(() => {
    card.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, []);
  if (!invoice) {
    return null;
  }
  return (
    <div className="wisp-confirm" ref={card}>
      <div className="wisp-confirm-eyebrow">Needs your approval</div>
      <div className="wisp-confirm-title">Send a payment reminder?</div>
      <dl className="wisp-confirm-rows">
        <dt>Invoice</dt>
        <dd className="wisp-mono">{invoice.number}</dd>
        <dt>Client</dt>
        <dd>{invoice.client}</dd>
        <dt>Amount</dt>
        <dd>{euros(invoice.amount)}</dd>
        <dt>Overdue</dt>
        <dd>{daysOverdue(invoice)} days</dd>
        <dt>To</dt>
        <dd className="wisp-mono">{invoice.email}</dd>
      </dl>
      <div className="wisp-confirm-actions">
        <button type="button" className="wisp-button-ghost" onClick={decline}>
          Decline
        </button>
        <button type="button" className="wisp-button-primary" onClick={approve}>
          Send reminder
        </button>
      </div>
    </div>
  );
}

function ReminderCard({ card }: { card: ToolCard }) {
  const invoiceNumber = String(card.arguments.invoiceNumber ?? "");
  const pending = usePendingConfirmation(invoiceNumber);
  if (!card.outcome && pending) {
    return (
      <ConfirmationCard
        invoiceNumber={invoiceNumber}
        approve={pending.approve}
        decline={pending.decline}
      />
    );
  }
  let detail = `Waiting for ${invoiceNumber}…`;
  let title = "Payment reminder";
  if (card.outcome?.status === "ok") {
    const receipt = card.outcome.result as unknown as ReminderReceipt;
    title = "Reminder sent";
    detail = `${receipt.invoiceNumber} · emailed to ${receipt.sentTo}`;
  }
  if (card.outcome?.status === "declined") {
    title = "Reminder declined";
    detail = `${invoiceNumber} · nothing was sent`;
  }
  if (
    card.outcome &&
    card.outcome.status !== "ok" &&
    card.outcome.status !== "declined"
  ) {
    detail = `${invoiceNumber} · ${failureText(card.outcome)}`;
  }
  return (
    <CardFrame tone={outcomeTone(card.outcome)} title={title} detail={detail} />
  );
}

export function ToolCards({ calls }: { calls: ToolCard[] }) {
  return (
    <div className="wisp-tools">
      {calls.map((card) => {
        if (card.name === findInvoicesTool) {
          return <LookupCard key={card.callID} card={card} />;
        }
        if (card.name === sendPaymentReminderTool) {
          return <ReminderCard key={card.callID} card={card} />;
        }
        return (
          <CardFrame
            key={card.callID}
            tone={outcomeTone(card.outcome)}
            title={card.name}
            detail={failureText(card.outcome)}
          />
        );
      })}
    </div>
  );
}
