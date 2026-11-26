import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantWidget } from "../assistant/assistantWidget.js";
import { loadCase } from "../demoConfig.js";
import { ClinicApp } from "./clinicApp.js";
import { clinicCase } from "./clinicCase.js";
import "../assistant/wispShell.css";
import "../assistant/wispMessages.css";
import "../assistant/wispCards.css";
import "../assistant/wispAttachments.css";
import "./clinic.css";

async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const connection = await loadCase("clinic");
  createRoot(root).render(
    <StrictMode>
      <ClinicApp chat={<AssistantWidget connection={connection} widgetCase={clinicCase} />} />
    </StrictMode>,
  );
}

void start();
