import { useState } from "react";
import { ConversationProvider } from "@wisp-embed/react/conversationProvider";
import type { CaseConnection } from "../demoConfig.js";
import { AssistantPanel } from "./assistantPanel.js";
import { InvoiceTools } from "./invoiceTools.js";

export function AssistantWidget({ connection }: { connection: CaseConnection }) {
  const [open, setOpen] = useState(false);
  const { serviceURL, assistantID, getSessionToken, verification } = connection;
  return (
    <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} getSessionToken={getSessionToken} verification={verification}>
      <InvoiceTools />
      <div className="wisp-root">
        {open && <AssistantPanel verified={verification !== "off"} onClose={() => setOpen(false)} />}
        {!open && (
          <button type="button" className="wisp-launcher" onClick={() => setOpen(true)}>
            <span className="wisp-launcher-glow" />
            <span className="wisp-launcher-label">Ask the assistant</span>
            <span className="wisp-launcher-by">by Wisp</span>
          </button>
        )}
      </div>
    </ConversationProvider>
  );
}
