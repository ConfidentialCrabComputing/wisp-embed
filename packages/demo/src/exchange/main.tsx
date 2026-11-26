import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantWidget } from "../assistant/assistantWidget.js";
import { loadCase } from "../demoConfig.js";
import { ExchangeApp } from "./exchangeApp.js";
import { exchangeCase } from "./exchangeCase.js";
import "../assistant/wispShell.css";
import "../assistant/wispMessages.css";
import "../assistant/wispCards.css";
import "../assistant/wispAttachments.css";
import "./exchange.css";

async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const connection = await loadCase("exchange");
  createRoot(root).render(
    <StrictMode>
      <ExchangeApp chat={<AssistantWidget connection={connection} widgetCase={exchangeCase} />} />
    </StrictMode>,
  );
}

void start();
