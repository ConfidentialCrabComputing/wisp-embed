import { bridgeVersion, isHello, parsePanelMessage } from "../shared/messages.js";
import type { LoaderMessage, Overrides, PanelMessage } from "../shared/messages.js";

export interface Bridge {
  send: (message: LoaderMessage) => void;
  close: () => void;
}

export type BridgeFailure = "timeout" | "version";

const connectTimeoutMs = 20_000;
const loadedTimeoutMs = 4_000;
const windowMs = 10_000;
const maxPerWindow = 60;

/*
 * Opens the private channel to the panel. Only a hello from this very frame
 * and its own origin is answered, and the answer, which carries a message
 * port and echoes the panel's challenge, goes to that origin alone. A reload
 * of the frame says hello again and gets a new port; the old one is closed.
 * A frame that loaded without a hello, such as a refused one, fails sooner.
 */
export function connectPanel(frame: HTMLIFrameElement, panelOrigin: string, overrides: Overrides, handlers: { onConnected: () => void; onMessage: (message: PanelMessage) => void; onFailure: (failure: BridgeFailure) => void }): Bridge {
  let port: MessagePort | undefined;
  let received = 0;
  let windowStart = 0;
  let timer = setTimeout(() => handlers.onFailure("timeout"), connectTimeoutMs);
  frame.onload = () => {
    if (!port) {
      clearTimeout(timer);
      timer = setTimeout(() => handlers.onFailure("timeout"), loadedTimeoutMs);
    }
  };
  const withinRate = () => {
    const now = performance.now();
    if (now - windowStart > windowMs) {
      windowStart = now;
      received = 0;
    }
    received += 1;
    return received <= maxPerWindow;
  };
  const onHello = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow || event.origin !== panelOrigin || !isHello(event.data)) {
      return;
    }
    clearTimeout(timer);
    if (event.data.wisp !== bridgeVersion) {
      handlers.onFailure("version");
      return;
    }
    port?.close();
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = (sent) => {
      const message = parsePanelMessage(sent.data);
      if (message && withinRate()) {
        handlers.onMessage(message);
      }
    };
    frame.contentWindow?.postMessage({ wisp: bridgeVersion, kind: "connect", challenge: event.data.challenge, overrides }, panelOrigin, [channel.port2]);
    handlers.onConnected();
  };
  window.addEventListener("message", onHello);
  return {
    send: (message) => port?.postMessage(message),
    close: () => {
      clearTimeout(timer);
      window.removeEventListener("message", onHello);
      port?.close();
      port = undefined;
    },
  };
}
