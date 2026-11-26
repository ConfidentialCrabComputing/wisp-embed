import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantWidget } from "../assistant/assistantWidget.js";
import { loadCase } from "../demoConfig.js";
import type { CaseConnection } from "../demoConfig.js";
import type { WidgetCase } from "../assistant/widgetCase.js";
import { people, usePortal } from "./hr.js";
import { HrApp } from "./hrApp.js";
import { hrCase } from "./hrCase.js";
import "../assistant/wispShell.css";
import "../assistant/wispMessages.css";
import "../assistant/wispCards.css";
import "../assistant/wispAttachments.css";
import "./hr.css";

interface Seat {
  connection: CaseConnection;
  widgetCase: WidgetCase;
}

/* Each person has an End User of their own, so signing in as another one starts another chat with another history. */
function Portal({ seats }: { seats: Record<string, Seat> }) {
  const { person } = usePortal();
  const seat = seats[person];
  return <HrApp chat={seat && <AssistantWidget key={person} connection={seat.connection} widgetCase={seat.widgetCase} />} />;
}

async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const seats: Record<string, Seat> = {};
  for (const person of people) {
    seats[person.key] = { connection: await loadCase("hr", person.key), widgetCase: hrCase(person) };
  }
  createRoot(root).render(
    <StrictMode>
      <Portal seats={seats} />
    </StrictMode>,
  );
}

void start();
