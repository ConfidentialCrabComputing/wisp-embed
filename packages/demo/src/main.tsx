import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantWidget } from "./assistant/assistantWidget.js";
import { loadCase } from "./demoConfig.js";
import { TallyfoxApp } from "./host/tallyfoxApp.js";
import { tallyfoxCase } from "./host/tallyfoxCase.js";
import "./host/tallyfox.css";
import "./assistant/wispShell.css";
import "./assistant/wispMessages.css";
import "./assistant/wispCards.css";
import "./assistant/wispAttachments.css";

async function start(): Promise<void> {
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no #root");
  }
  const connection = await loadCase("tallyfox");
  createRoot(root).render(
    <StrictMode>
      <TallyfoxApp />
      <AssistantWidget connection={connection} widgetCase={tallyfoxCase} />
    </StrictMode>,
  );
}

void start();
