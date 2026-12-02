import { useEffect } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import type { Route } from "./consoleRoutes.js";

const pageNames: Record<Exclude<Route["view"], "knowledgeBase">, string> = {
  assistants: "the Assistants page",
  apiKeys: "the API keys page",
  usage: "the Usage page",
  members: "the Members page",
  enrollmentKey: "the Enrollment key page",
  organizations: "the Operator's Organizations page",
  operatorUsage: "the Operator's usage page",
};

export function pageContext(route: Route): string {
  if (route.view === "knowledgeBase") {
    return `The Member has the editor of the Assistant with assistantID "${route.assistantID}" open.`;
  }
  return `The Member has ${pageNames[route.view]} open.`;
}

export function CopilotPageContext({ route }: { route: Route }) {
  const { conversationID, sendContextualUpdate } = useConversation();
  const text = pageContext(route);
  useEffect(() => {
    if (!conversationID) {
      return;
    }
    sendContextualUpdate(text).catch((error: unknown) =>
      console.warn("The Contextual Update was not sent", error),
    );
  }, [conversationID, text, sendContextualUpdate]);
  return null;
}
