import type { FormatName } from "@usewisp/embed-protocol/themes";
import type { LauncherConfig } from "../shared/launcherConfig.js";
import { avatar, button, element, icon, launcherFace } from "./drawing.js";
import type { LoaderTexts } from "./texts.js";

export interface EntryHandlers {
  toggle: () => void;
  open: () => void;
  ask: (question: number) => void;
  dismissTeaser: () => void;
}

export interface Entry {
  elements: HTMLElement[];
  main: HTMLButtonElement;
  name: string;
}

export interface EntryOptions {
  config: LauncherConfig;
  format: FormatName;
  texts: LoaderTexts;
  label: string;
  teaserHidden: boolean;
}

function suggestions(options: EntryOptions, handlers: EntryHandlers): HTMLElement[] {
  const { questions } = options.config;
  if (questions.length === 0) {
    return [];
  }
  const list = element("div", "chips");
  questions.forEach((question, index) => {
    const chip = button("chip", question);
    chip.onclick = () => handlers.ask(index);
    list.append(chip);
  });
  return [list];
}

/*
 * A button that looks like a field. The visitor types in the panel's own
 * frame, which the click opens with the cursor in its field, so nothing
 * typed ever passes through the site's page.
 */
function field(options: EntryOptions, handlers: EntryHandlers): HTMLButtonElement {
  const box = button("field");
  const send = element("i", "send");
  send.append(icon("send"));
  box.append(element("span", "", options.config.placeholder || options.texts.placeholder), send);
  box.onclick = handlers.open;
  return box;
}

function launcher(options: EntryOptions, handlers: EntryHandlers): HTMLButtonElement {
  const main = button("launcher");
  const face = element("i", "launcher-face");
  face.append(launcherFace(options.config));
  main.append(face, icon("down"), element("span", "", options.label));
  main.onclick = handlers.toggle;
  return main;
}

/** A few words of the assistant beside the closed widget, which open it. */
export function teaserCard(options: EntryOptions, handlers: Pick<EntryHandlers, "open" | "dismissTeaser">, words: string): HTMLElement {
  const card = element("div", "teaser");
  const message = button("teaser-text");
  message.append(avatar(options.config), element("span", "", words));
  message.onclick = handlers.open;
  const hide = button("teaser-close");
  hide.setAttribute("aria-label", options.texts.hideTeaser);
  hide.append(icon("close"));
  hide.onclick = () => {
    card.remove();
    handlers.dismissTeaser();
  };
  card.append(message, hide);
  return card;
}

function teaserEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const main = launcher(options, handlers);
  const entry = { elements: [main], main, name: options.label || options.texts.open };
  if (options.teaserHidden) {
    return entry;
  }
  return { ...entry, elements: [teaserCard(options, handlers, options.config.teaser || options.texts.teaser), main] };
}

function barEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const bar = element("div", "bar");
  const row = element("div", "bar-row");
  const main = field(options, handlers);
  row.append(avatar(options.config), main);
  bar.append(...suggestions(options, handlers), row);
  return { elements: [bar], main, name: options.texts.open };
}

function blockEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const block = element("section", "block");
  const heading = element("div", "block-heading");
  const words = element("div");
  words.append(element("b", "", options.config.blockTitle || options.texts.blockTitle), element("small", "", options.texts.blockNote));
  heading.append(avatar(options.config), words);
  const main = field(options, handlers);
  block.append(heading, main, ...suggestions(options, handlers));
  return { elements: [block], main, name: options.config.blockTitle || options.texts.blockTitle };
}

function sideEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const main = button("tab");
  main.append(launcherFace(options.config), element("span", "", options.label || options.texts.tab));
  main.onclick = handlers.toggle;
  return { elements: [main], main, name: options.label || options.texts.tab };
}

function searchEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const main = button("search-button");
  const name = options.label || options.texts.search;
  main.append(icon("search"), element("span", "", name), element("kbd", "", "/"));
  main.onclick = handlers.open;
  return { elements: [main], main, name };
}

function bubbleEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  const main = launcher(options, handlers);
  return { elements: [main], main, name: options.label || options.texts.open };
}

const entries: Record<FormatName, (options: EntryOptions, handlers: EntryHandlers) => Entry> = {
  bubble: bubbleEntry,
  teaser: teaserEntry,
  bar: barEntry,
  side: sideEntry,
  block: blockEntry,
  search: searchEntry,
};

/** Builds the closed widget of one format. The Console's preview shows the same elements. */
export function createEntry(options: EntryOptions, handlers: EntryHandlers): Entry {
  return entries[options.format](options, handlers);
}
