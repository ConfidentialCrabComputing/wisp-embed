import { readOptions } from "./options.js";
import type { LoaderOptions } from "./options.js";
import { createWidget } from "./widget.js";
import type { WispWidget } from "./widget.js";

const mark = Symbol.for("wisp-embed/installation");

type MarkedWidget = WispWidget & { [mark]?: string };

const page = window as unknown as { Wisp?: MarkedWidget };

function warn(message: string): void {
  console.warn(`Wisp: ${message}`);
}

function currentScript(): HTMLOrSVGElement | undefined {
  if (document.currentScript instanceof HTMLScriptElement) {
    return document.currentScript;
  }
  return [...document.querySelectorAll<HTMLScriptElement>("script[data-installation-id], script[src*='/embed/']")].at(-1);
}

function mount(options: LoaderOptions): void {
  if (page.Wisp !== undefined) {
    if (page.Wisp[mark] !== options.installationID) {
      warn("window.Wisp is already in use on this page, so this installation was not added.");
    }
    return;
  }
  const widget: MarkedWidget | undefined = createWidget(options, () => {
    if (page.Wisp === widget) {
      delete page.Wisp;
    }
  });
  if (!widget) {
    warn("the installation ID is not valid here.");
    return;
  }
  Object.defineProperty(widget, mark, { value: options.installationID });
  page.Wisp = widget;
}

function start(): void {
  const options = readOptions(currentScript());
  if (!options) {
    warn("this script has no valid installation. Copy the snippet from the Console again.");
    return;
  }
  if (options.unavailable) {
    warn("this installation is disabled or not published yet, so nothing is shown.");
  }
  if (document.readyState !== "loading") {
    mount(options);
    return;
  }
  document.addEventListener("DOMContentLoaded", () => mount(options), { once: true });
}

try {
  start();
} catch {
  warn("the assistant could not start. The page is not affected.");
}
