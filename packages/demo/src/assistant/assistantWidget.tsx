import { useState } from "react";
import { ConversationProvider } from "@wisp-embed/react/conversationProvider";
import { AssistantPanel } from "./assistantPanel.js";
import { InvoiceTools } from "./invoiceTools.js";
import { fetchSessionToken } from "./sessionToken.js";

export function AssistantWidget({ serviceURL, assistantID }: { serviceURL: string; assistantID: string }) {
  const [open, setOpen] = useState(false);
  return (
    <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} getSessionToken={fetchSessionToken} verification="off">
      <InvoiceTools />
      <div className="wisp-root">
        {open && <AssistantPanel onClose={() => setOpen(false)} />}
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
