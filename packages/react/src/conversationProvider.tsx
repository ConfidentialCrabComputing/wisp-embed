import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { defaultKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import type { BrowserKeyStore } from "@usewisp/embed-sdk/browserKeyStore";
import { isSessionTokenSourceError } from "@usewisp/embed-sdk/client";
import type { ClientOptions, SessionTokenSourceError } from "@usewisp/embed-sdk/client";
import { createConversationController } from "./conversationController.js";
import type { ConversationCallbacks } from "./conversationTypes.js";
import { ConversationContext } from "./conversationContext.js";

export interface ConversationProviderProps extends ConversationCallbacks {
  serviceURL: string;
  assistantID: string;
  endUserKey?: string;
  getSessionToken?: GetSessionToken;
  browserKey?: true;
  browserKeyScope?: string;
  browserKeyStore?: ClientOptions["browserKeyStore"];
  onBrowserKeyStorageUnavailable?: () => void;
  fetch?: typeof fetch;
  verification?: "off";
  children?: ReactNode;
}

type GetSessionToken = NonNullable<ClientOptions["getSessionToken"]>;

function tokenSource(tokens: RefObject<GetSessionToken | undefined>, failed: (error: SessionTokenSourceError) => void, succeeded: () => void): GetSessionToken | undefined {
  const first = tokens.current;
  if (!first) {
    return undefined;
  }
  return async () => {
    try {
      const token = await (tokens.current ?? first)();
      succeeded();
      return token;
    } catch (error) {
      if (isSessionTokenSourceError(error)) {
        failed(error);
      }
      throw error;
    }
  };
}

const storeNames = new WeakMap<BrowserKeyStore, number>();
let namedStores = 0;

function storeName(store: BrowserKeyStore): number {
  let name = storeNames.get(store);
  if (name === undefined) {
    namedStores += 1;
    name = namedStores;
    storeNames.set(store, name);
  }
  return name;
}

function usedStore(props: ConversationProviderProps): BrowserKeyStore | undefined {
  if (props.getSessionToken && !props.browserKey) {
    return undefined;
  }
  return props.browserKeyStore ?? defaultKeyStore();
}

function originOf(serviceURL: string): string {
  try {
    return new URL(serviceURL).origin;
  } catch {
    return serviceURL;
  }
}

function endUserOf(props: ConversationProviderProps): string {
  const store = usedStore(props);
  const endUserKey = props.endUserKey ?? null;
  if (!store) {
    return JSON.stringify(["sessionToken", endUserKey]);
  }
  let mode = "browserKey";
  if (props.getSessionToken) {
    mode = "sessionTokenAndBrowserKey";
  }
  return JSON.stringify([mode, originOf(props.serviceURL), props.assistantID.toLowerCase(), props.browserKeyScope ?? null, storeName(store), endUserKey]);
}

/*
 * Owns one Wisp Embed client for its children: the controller is created
 * once, the client by an effect, so that StrictMode's setup, cleanup and
 * setup leave one live client with every Client Tool and subscription
 * attached again. The callbacks, the token source and the storage report are
 * read through refs, so changing them never replaces the client; another
 * fetch or verification does, and keeps the open Conversation, as another
 * service or Assistant does beside getSessionToken.
 */
function EndUserProvider(props: ConversationProviderProps) {
  const [controller] = useState(createConversationController);
  const tokens = useRef(props.getSessionToken);
  tokens.current = props.getSessionToken;
  const storageAlert = useRef(props.onBrowserKeyStorageUnavailable);
  storageAlert.current = props.onBrowserKeyStorageUnavailable;
  const { onMessage, onStatusChange, onError } = props;
  controller.setCallbacks({ onMessage, onStatusChange, onError });
  const { serviceURL, assistantID, fetch, verification, browserKeyScope, browserKey } = props;
  const browserKeyStore = usedStore(props);
  useEffect(() => {
    let live = true;
    const detach = controller.attach({
      serviceURL,
      assistantID,
      fetch,
      verification,
      browserKeyScope,
      browserKey,
      browserKeyStore,
      getSessionToken: tokenSource(
        tokens,
        (error) => {
          if (live) {
            controller.tokenSourceFailed(error);
          }
        },
        () => {
          if (live) {
            controller.tokenSourceSucceeded();
          }
        },
      ),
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
  }, [controller, serviceURL, assistantID, fetch, verification, browserKeyScope, browserKey, browserKeyStore]);
  return <ConversationContext.Provider value={controller}>{props.children}</ConversationContext.Provider>;
}

/*
 * The provider of one End User at a time. Without getSessionToken the client
 * uses the Browser Key of browserKeyScope in browserKeyStore, for the service
 * and the Assistant; with getSessionToken and browserKey, the Browser Key of
 * browserKeyStore proves itself beside the backend's token. Another
 * endUserKey, another scope,
 * store, service or Assistant with a Browser Key, or adding or removing
 * getSessionToken or browserKey, is another End User: the provider and its children mount again, with a new controller
 * whose view starts empty, and the previous one's client, open Conversation,
 * dictation and Client Tools end with it. When getSessionToken throws a
 * SessionTokenSourceError, the open Conversation ends, the view empties and
 * the status is error with the error's kind as its message, until
 * getSessionToken returns a token again or a later operation succeeds or
 * fails with another code.
 */
export function ConversationProvider(props: ConversationProviderProps) {
  return <EndUserProvider key={endUserOf(props)} {...props} />;
}
