import { bridgeVersion, isConnect, parseLoaderMessage } from "../shared/messages.js";
import type { ContextFields, LoaderMessage, Overrides, PageSnapshot, PanelMessage } from "../shared/messages.js";

export interface PageAnswer {
  page: PageSnapshot | null;
  fields: ContextFields;
}

export interface HostBridge {
  overrides: Overrides;
  send: (message: PanelMessage) => void;
  subscribe: (listener: (message: LoaderMessage) => void) => () => void;
  readPage: (selector: string, withText: boolean) => Promise<PageAnswer>;
}

const connectWaitMs = 10_000;
const pageWaitMs = 2_000;
const nothing: PageAnswer = { page: null, fields: {} };

function createBridge(port: MessagePort, overrides: Overrides): HostBridge {
  const listeners = new Set<(message: LoaderMessage) => void>();
  const queued: LoaderMessage[] = [];
  const waiting = new Map<number, (answer: PageAnswer) => void>();
  let requests = 0;
  port.onmessage = (event) => {
    const message = parseLoaderMessage(event.data);
    if (!message) {
      return;
    }
    if (message.kind === "page") {
      waiting.get(message.requestID)?.({ page: message.page, fields: message.fields });
      waiting.delete(message.requestID);
      return;
    }
    if (listeners.size === 0) {
      queued.push(message);
      return;
    }
    listeners.forEach((listener) => listener(message));
  };
  const send = (message: PanelMessage) => port.postMessage(message);
  return {
    overrides,
    send,
    subscribe: (listener) => {
      listeners.add(listener);
      queued.splice(0).forEach(listener);
      return () => listeners.delete(listener);
    },
    readPage: (selector, withText) => {
      requests += 1;
      const requestID = requests;
      return new Promise((resolve) => {
        waiting.set(requestID, resolve);
        setTimeout(() => {
          waiting.delete(requestID);
          resolve(nothing);
        }, pageWaitMs);
        send({ kind: "readPage", requestID, selector, withText });
      });
    },
  };
}

/** The bridge of a panel on its own page: there is no site to read, to size or to close to. */
export function ownPageBridge(): HostBridge {
  return { overrides: {}, send: () => undefined, subscribe: () => () => undefined, readPage: () => Promise.resolve(nothing) };
}

/*
 * Connects the panel to the loader of its site before anything reads storage
 * or calls the service. The panel must be framed by the top-level page of
 * that one site, which answers a fresh challenge with a private port.
 */
export function connectHost(siteOrigin: string): Promise<HostBridge> {
  const host = window.parent;
  if (host === window || host !== window.top) {
    return Promise.reject(new Error("The panel runs only inside its site"));
  }
  const challenge = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      reject(new Error("The site did not answer"));
    }, connectWaitMs);
    const onMessage = (event: MessageEvent) => {
      const [port] = event.ports;
      if (event.source !== host || event.origin !== siteOrigin || !port || !isConnect(event.data, challenge)) {
        return;
      }
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(createBridge(port, event.data.overrides));
    };
    window.addEventListener("message", onMessage);
    host.postMessage({ wisp: bridgeVersion, kind: "hello", challenge }, siteOrigin);
  });
}
