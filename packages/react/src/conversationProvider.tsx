import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import type { ClientOptions } from "@usewisp/embed-sdk/client";
import { createConversationController } from "./conversationController.js";
import type { ConversationCallbacks } from "./conversationTypes.js";
import { ConversationContext } from "./conversationContext.js";

export interface ConversationProviderProps extends ConversationCallbacks {
  serviceURL: string;
  assistantID: string;
  getSessionToken?: GetSessionToken;
  browserKeyScope?: string;
  browserKeyStore?: ClientOptions["browserKeyStore"];
  onBrowserKeyStorageUnavailable?: () => void;
  fetch?: typeof fetch;
  verification?: "off";
  children?: ReactNode;
}

type GetSessionToken = NonNullable<ClientOptions["getSessionToken"]>;

function tokenSource(tokens: RefObject<GetSessionToken | undefined>): GetSessionToken | undefined {
  const first = tokens.current;
  if (!first) {
    return undefined;
  }
  return () => (tokens.current ?? first)();
}

const storeNames = new WeakMap<object, number>();
let namedStores = 0;

function storeName(store: ConversationProviderProps["browserKeyStore"]): number {
  if (!store) {
    return 0;
  }
  let name = storeNames.get(store);
  if (name === undefined) {
    namedStores += 1;
    name = namedStores;
    storeNames.set(store, name);
  }
  return name;
}

/*
 * Owns one Wisp Embed client for its children: the controller is created
 * once, the client by an effect, so that StrictMode's setup, cleanup and
 * setup leave one live client with every Client Tool and subscription
 * attached again. The callbacks and the token source are read through refs,
 * so changing them never replaces the client; a different service, Assistant
 * or fetch does.
 */
function EndUserProvider(props: ConversationProviderProps) {
  const [controller] = useState(createConversationController);
  const tokens = useRef(props.getSessionToken);
  tokens.current = props.getSessionToken;
  const storageAlert = useRef(props.onBrowserKeyStorageUnavailable);
  storageAlert.current = props.onBrowserKeyStorageUnavailable;
  const { onMessage, onStatusChange, onError } = props;
  controller.setCallbacks({ onMessage, onStatusChange, onError });
  const { serviceURL, assistantID, fetch, verification, browserKeyScope, browserKeyStore } = props;
  useEffect(() => {
    let live = true;
    const detach = controller.attach({
      serviceURL,
      assistantID,
      fetch,
      verification,
      browserKeyScope,
      browserKeyStore,
      getSessionToken: tokenSource(tokens),
      onBrowserKeyStorageUnavailable: () => {
        if (live) {
          storageAlert.current?.();
        }
      },
    });
    return () => {
      live = false;
      detach();
    };
  }, [controller, serviceURL, assistantID, fetch, verification, browserKeyScope, browserKeyStore]);
  return <ConversationContext.Provider value={controller}>{props.children}</ConversationContext.Provider>;
}

/*
 * The provider of one End User at a time. Without getSessionToken the client
 * uses the Browser Key of browserKeyScope in browserKeyStore. Another scope
 * or store, or adding or removing getSessionToken, is another End User: the
 * provider and its children mount again, with a new controller whose view
 * starts empty, and the previous one's client, session, dictation and Client
 * Tools end with it.
 */
export function ConversationProvider(props: ConversationProviderProps) {
  const endUser = JSON.stringify([props.getSessionToken !== undefined, props.browserKeyScope ?? null, storeName(props.browserKeyStore)]);
  return <EndUserProvider key={endUser} {...props} />;
}
