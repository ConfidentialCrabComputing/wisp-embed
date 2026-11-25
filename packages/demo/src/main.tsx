import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AssistantWidget } from "./assistant/assistantWidget.js";
import { TallyfoxApp } from "./host/tallyfoxApp.js";
import "./host/tallyfox.css";
import "./assistant/wispShell.css";
import "./assistant/wispMessages.css";
import "./assistant/wispCards.css";
import "./assistant/wispAttachments.css";

const serviceURL = import.meta.env.VITE_WISP_SERVICE_URL as string | undefined;
const assistantID = import.meta.env.VITE_WISP_ASSISTANT_ID as string | undefined;
const root = document.getElementById("root");

if (!serviceURL || !assistantID || !root) {
  throw new Error("VITE_WISP_SERVICE_URL and VITE_WISP_ASSISTANT_ID are required: start the demo with pnpm demo");
}

createRoot(root).render(
  <StrictMode>
    <TallyfoxApp />
    <AssistantWidget serviceURL={serviceURL} assistantID={assistantID} />
  </StrictMode>,
);
