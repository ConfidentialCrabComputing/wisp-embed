import { useState } from "react";
import { ConversationProvider } from "@usewisp/embed-react/conversationProvider";
import type { CaseConnection } from "../demoConfig.js";
import { AssistantPanel } from "./assistantPanel.js";
import { WidgetCaseContext } from "./widgetCase.js";
import type { WidgetCase } from "./widgetCase.js";

function rootClass(widgetCase: WidgetCase): string {
  let name = "wisp-root";
  if (widgetCase.docked) {
    name += " wisp-root-docked";
  }
  if (widgetCase.dark) {
    name += " wisp-root-dark";
  }
  return name;
}

/* The chat widget every chat case shares. A docked case shows the panel as part of its layout; the others get a launcher. */
export function AssistantWidget({ connection, widgetCase }: { connection: CaseConnection; widgetCase: WidgetCase }) {
  const [open, setOpen] = useState(widgetCase.docked === true);
  const { serviceURL, assistantID, getSessionToken, verification } = connection;
  return (
    <ConversationProvider serviceURL={serviceURL} assistantID={assistantID} getSessionToken={getSessionToken} verification={verification}>
      <WidgetCaseContext.Provider value={widgetCase}>
        <widgetCase.Tools />
        <div className={rootClass(widgetCase)}>
          {open && <AssistantPanel verified={verification !== "off"} onClose={() => setOpen(false)} />}
          {!open && (
            <button type="button" className="wisp-launcher" onClick={() => setOpen(true)}>
              <span className="wisp-launcher-glow" />
              <span className="wisp-launcher-label">Ask the assistant</span>
              <span className="wisp-launcher-by">by Wisp</span>
            </button>
          )}
        </div>
      </WidgetCaseContext.Provider>
    </ConversationProvider>
  );
}
