import { useEffect, useRef } from "react";
import { useConversation } from "@usewisp/embed-react/useConversation";
import type { AssistantView, Route } from "./consoleRoutes.js";

const pageNames: Record<Exclude<Route["view"], AssistantView>, string> = {
  assistants: "the Assistants page",
  install: "the Sites page",
  houseStyle: "the House Style page",
  connect: "the page that connects a site and its back office",
  disconnect: "the page that disconnects a site and its back office",
  apiKeys: "the API keys page",
  usage: "the Usage page",
  members: "the Members page",
  enrollmentKey: "the Enrollment key page",
  organizations: "the Operator's Organizations page",
  operatorUsage: "the Operator's usage page",
};

const assistantIDPattern = /^[A-Za-z0-9_-]{1,200}$/;

export function pageContext(route: Route): string {
  if ("assistantID" in route) {
    if (!assistantIDPattern.test(route.assistantID)) {
      return "The Member has the editor of an Assistant open, from a link that names no valid assistantID.";
    }
    return `The Member has the editor of the Assistant with assistantID "${route.assistantID}" open.`;
  }
  return `The Member has ${pageNames[route.view]} open.`;
}

export function CopilotPageContext({
  route,
  shown,
}: {
  route: Route;
  shown: boolean;
}) {
  const { conversationID, sendContextualUpdate } = useConversation();
  const sent = useRef("");
  const text = pageContext(route);
  useEffect(() => {
    const update = `${conversationID}\n${text}`;
    if (!conversationID || !shown || sent.current === update) {
      return;
    }
    sent.current = update;
    sendContextualUpdate(text).catch((error: unknown) =>
      console.warn("The Contextual Update was not sent", error),
    );
  }, [conversationID, text, shown, sendContextualUpdate]);
  return null;
}
