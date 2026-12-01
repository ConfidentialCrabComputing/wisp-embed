import { useEffect, useRef } from "react";
import type { ToolCard } from "@usewisp/embed-react/conversationStore";
import type { ToolOutcome } from "@usewisp/embed-protocol/toolResult";
import { usePendingConfirmation } from "./confirmations.js";
import type { PendingConfirmation } from "./confirmations.js";
import { useWidgetCase } from "./widgetCase.js";
import type { CardView } from "./widgetCase.js";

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

function failureText(outcome: ToolOutcome): string {
  if (outcome.status === "ok") {
    return "";
  }
  if (outcome.status === "error") {
    return outcome.message;
  }
  return uncertainLabels[outcome.status] ?? outcome.message;
}

function ConfirmationCard({ view, pending }: { view: NonNullable<CardView["confirmation"]>; pending: PendingConfirmation }) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void card.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, []);
  return (
    <div className="wisp-confirm" ref={card}>
      <div className="wisp-confirm-eyebrow">Needs your approval</div>
      <div className="wisp-confirm-title">{view.title}</div>
      <dl className="wisp-confirm-rows">
        {view.rows.map(([label, value]) => (
          <div key={label} style={{ display: "contents" }}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="wisp-confirm-actions">
        <button type="button" className="wisp-button-ghost" onClick={pending.decline}>
          Decline
        </button>
        <button type="button" className="wisp-button-primary" onClick={pending.approve}>
          {view.action}
        </button>
      </div>
    </div>
  );
}

function CallCard({ card }: { card: ToolCard }) {
  const view = useWidgetCase().describe(card) ?? { title: card.name, detail: "" };
  const pending = usePendingConfirmation(view.confirmation?.key);
  if (!card.outcome && pending && view.confirmation) {
    return <ConfirmationCard view={view.confirmation} pending={pending} />;
  }
  let detail = view.detail;
  if (card.outcome && card.outcome.status !== "ok" && card.outcome.status !== "declined") {
    detail = failureText(card.outcome);
  }
  return (
    <div className={`wisp-tool wisp-tool-${outcomeTone(card.outcome)}`}>
      <div className="wisp-tool-head">
        <span className="wisp-tool-dot" />
        <span className="wisp-tool-title">{view.title}</span>
        <span className="wisp-tool-runs">ran in your browser</span>
      </div>
      <div className="wisp-tool-detail">{detail}</div>
    </div>
  );
}

export function ToolCards({ calls }: { calls: ToolCard[] }) {
  return (
    <div className="wisp-tools">
      {calls.map((card) => (
        <CallCard key={card.callID} card={card} />
      ))}
    </div>
  );
}
