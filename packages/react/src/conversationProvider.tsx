import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ClientOptions } from "@usewisp/embed-sdk/client";
import { createConversationController } from "./conversationController.js";
import type { ConversationCallbacks } from "./conversationTypes.js";
import { ConversationContext } from "./conversationContext.js";

export interface ConversationProviderProps extends ConversationCallbacks {
  serviceURL: string;
  assistantID: string;
  getSessionToken: NonNullable<ClientOptions["getSessionToken"]>;
  fetch?: typeof fetch;
  verification?: "off";
  children?: ReactNode;
}

/*
 * Owns one Wisp Embed client for its children: the controller is created
 * once, the client by an effect, so that StrictMode's setup, cleanup and
 * setup leave one live client with every Client Tool and subscription
 * attached again. The callbacks and the token source are read through refs,
 * so changing them never replaces the client; a different service, Assistant
 * or fetch does.
 */
export function ConversationProvider(props: ConversationProviderProps) {
  const [controller] = useState(createConversationController);
  const tokens = useRef(props.getSessionToken);
  tokens.current = props.getSessionToken;
  const { onMessage, onStatusChange, onError } = props;
  controller.setCallbacks({ onMessage, onStatusChange, onError });
  const { serviceURL, assistantID, fetch, verification } = props;
  useEffect(() => controller.attach({ serviceURL, assistantID, fetch, verification, getSessionToken: () => tokens.current() }), [controller, serviceURL, assistantID, fetch, verification]);
  return <ConversationContext.Provider value={controller}>{props.children}</ConversationContext.Provider>;
}
