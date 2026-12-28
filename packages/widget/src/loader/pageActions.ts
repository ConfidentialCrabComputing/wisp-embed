import type { Locale } from "../shared/locale.js";
import type { SiteTool } from "./siteTools.js";

const own = "[data-wisp-widget]";
const mostLinks = 60;
const mostFields = 40;
const mostButtons = 30;
const lightMs = 2600;
const notThere = /\/(?:wp-admin|wp-login|admin|api)(?:\/|\.|$)|log-?out|sign-?out|deconnexion|delete|remove|unsubscribe/i;
const lastStep = /\b(?:pay|place (?:the |my )?order|order now|buy now|checkout now|delete|remove account|unsubscribe|payer|commander|passer (?:la |ma )?commande|acheter|supprimer|résilier)\b/i;
const secret = /password|passwd|card|cvc|cvv|iban|expir|security.?code/i;
const consent = /terms|conditions|consent|newsletter|privacy|cgv|j’accepte|j'accepte|i agree|i accept/i;

const texts = {
  en: { press: "Press “{name}”", yes: "Yes, press it", page: "On the page", filled: "Filled in", undo: "Undo", undone: "Taken back" },
  fr: { press: "Appuyer sur « {name} »", yes: "Oui, appuyer", page: "Sur la page", filled: "Rempli", undo: "Annuler", undone: "Annulé" },
};

/** Without pretty addresses, WordPress names a page in the query. Anything else there could change something, so it is dropped. */
const contentKeys = new Set(["p", "page_id", "product", "post_type"]);

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const clean = (text: string | null | undefined) => (text ?? "").replaceAll(/\s+/g, " ").trim();
const plain = (text: string) => clean(text).normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

function isVisible(element: Element): boolean {
  return element.getClientRects().length > 0 && !element.closest(`${own},[hidden],[inert],[aria-hidden='true']`);
}

function visible<E extends Element>(selector: string): E[] {
  return [...document.querySelectorAll<E>(selector)].filter(isVisible);
}

/** The words of a label, without those of the field that it can hold. */
function wordsOf(label: Element | null | undefined): string {
  const copy = label?.cloneNode(true) as Element | undefined;
  copy?.querySelectorAll("select,textarea,button,small").forEach((inner) => inner.remove());
  return clean(copy?.textContent);
}

function labelOf(element: Element): string {
  if (element instanceof HTMLInputElement && element.type === "radio") {
    return clean(element.closest("fieldset")?.querySelector("legend")?.textContent) || element.name;
  }
  const { labels } = element as Field;
  return wordsOf(labels?.[0]) || clean(element.getAttribute("aria-label")) || clean(element.getAttribute("placeholder")) || clean(element.getAttribute("name"));
}

const optionOf = (input: HTMLInputElement) => clean(input.labels?.[0]?.textContent) || input.value;

function fields(): Map<string, Field[]> {
  const found = new Map<string, Field[]>();
  for (const field of visible<Field>("input:not([type=hidden],[type=password],[type=file],[type=submit],[type=button],[type=image],[type=reset],[type=search]),textarea,select")) {
    const name = labelOf(field);
    if (name && !field.disabled && !secret.test(`${name} ${field.name}`) && !field.matches("[autocomplete^='cc-']")) {
      found.set(name, [...(found.get(name) ?? []), field]);
    }
  }
  return found;
}

function buttons(): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const button of visible<HTMLButtonElement>("button,input[type=submit],input[type=button],[role=button]")) {
    const name = clean(button.textContent) || clean(button.value) || clean(button.ariaLabel);
    if (name && !button.matches(":disabled") && !found.has(name)) {
      found.set(name, button);
    }
  }
  return found;
}

function kindOf([first, ...others]: Field[]): object {
  if (first instanceof HTMLSelectElement) {
    return { choices: [...first.options].map((option) => clean(option.textContent)).slice(0, 40), empty: first.value === "" };
  }
  if (first instanceof HTMLInputElement && first.type === "radio") {
    const all = [first, ...others] as HTMLInputElement[];
    return { choices: all.map(optionOf), empty: !all.some((input) => input.checked) };
  }
  if (first instanceof HTMLInputElement && first.type === "checkbox") {
    return { choices: ["yes", "no"], empty: false };
  }
  return { empty: first?.value === "" };
}

/* A framework that draws the field again only sees a value written by the browser's own setter, then announced. */
function write(field: Field, value: string): void {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
  field.dispatchEvent(new Event("change", { bubbles: true }));
}

/** Writes one value and gives what takes it back; throws when the field cannot hold it. */
function fill(name: string, group: Field[], value: string): () => void {
  const [first] = group;
  if (first instanceof HTMLSelectElement) {
    const option = [...first.options].find((entry) => plain(entry.textContent) === plain(value));
    if (!option) {
      throw new Error(`${name}: choose one of ${[...first.options].map((entry) => clean(entry.textContent)).join(", ")}`);
    }
    const before = first.value;
    write(first, option.value);
    return () => write(first, before);
  }
  if (first instanceof HTMLInputElement && first.type === "radio") {
    const inputs = group as HTMLInputElement[];
    const before = inputs.find((input) => input.checked);
    const chosen = inputs.find((input) => plain(optionOf(input)) === plain(value));
    if (!chosen) {
      throw new Error(`${name}: choose one of ${inputs.map(optionOf).join(", ")}`);
    }
    chosen.click();
    return () => {
      chosen.checked = false;
      before?.click();
    };
  }
  if (first instanceof HTMLInputElement && first.type === "checkbox") {
    if (consent.test(name)) {
      throw new Error(`${name}: the person ticks this one themselves`);
    }
    const before = first.checked;
    if (before !== (plain(value) === "yes")) {
      first.click();
    }
    return () => {
      if (first.checked !== before) {
        first.click();
      }
    };
  }
  if (!first) {
    throw new Error(`${name}: no such field`);
  }
  const before = first.value;
  write(first, value);
  return () => write(first, before);
}

function lightUp(element: Element): void {
  let behavior: ScrollBehavior = "smooth";
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    behavior = "auto";
  }
  element.scrollIntoView({ block: "center", behavior });
  const lit = "0 0 0 4px rgba(255, 176, 32, .95), 0 0 0 12px rgba(255, 176, 32, .3)";
  const [none, on] = [{ boxShadow: "0 0 0 0 transparent" }, { boxShadow: lit, borderRadius: "4px" }];
  element.animate?.([none, { ...on, offset: 0.15 }, { ...on, offset: 0.8 }, none], { duration: lightMs, delay: 350 });
}

/** The smallest thing on the page that holds these words. */
function placeOf(words: string): Element | undefined {
  const wanted = plain(words);
  const holds = (element: Element) => isVisible(element) && plain(element.textContent ?? "").includes(wanted);
  let place = [document.querySelector("main"), document.body].find((root) => root && holds(root)) as Element | undefined;
  for (let next = place; next; next = [...next.children].find(holds)) {
    place = next;
  }
  return place;
}

/** Points at words of the page, now or as soon as the page has drawn them. */
export function pointAt(words: string, tries = 8): void {
  const place = placeOf(words);
  if (place && place !== document.body) {
    lightUp(place);
    return;
  }
  if (tries > 0) {
    setTimeout(() => pointAt(words, tries - 1), 400);
  }
}

function addressOf(page: string): URL {
  const url = new URL(page, location.href);
  if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) {
    throw new Error("Only a page of this site can be opened. Give the person the link instead.");
  }
  if (notThere.test(url.pathname)) {
    throw new Error("This address cannot be opened for the person.");
  }
  [...url.searchParams.keys()].filter((name) => !contentKeys.has(name)).forEach((name) => url.searchParams.delete(name));
  return url;
}

function links(): { text: string; page: string }[] {
  const found = new Map<string, string>();
  for (const link of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    const text = clean(link.textContent) || clean(link.ariaLabel);
    if (text && link.origin === location.origin && !link.closest(own) && !link.search && !notThere.test(link.pathname) && !found.has(link.pathname)) {
      found.set(link.pathname, text.slice(0, 80));
    }
  }
  return [...found].slice(0, mostLinks).map(([page, text]) => ({ text, page }));
}

/**
 * Whether a page is there: one that the open page links to is, and a site that lets its pages ask nothing opens only those.
 * Some pages, such as the checkout of PrestaShop, drop a HEAD request and only answer a GET.
 */
async function exists(url: URL): Promise<boolean> {
  if (links().some((link) => link.page === url.pathname)) {
    return true;
  }
  for (const method of ["HEAD", "GET"]) {
    try {
      return (await fetch(url, { method })).status !== 404;
    } catch {
      continue;
    }
  }
  return false;
}

export interface PageMoves {
  /** Does something to the page once the answer that is being written is finished. */
  afterAnswer: (work: () => void) => void;
  /** Leaves this page for another one, and points there at some words. */
  go: (address: string, words: string) => void;
  /** Lets the End User see the page when the panel covers it. */
  uncover: () => void;
}

/** The tools of the page itself, the same on every site. A site can replace one by registering its own under the same name. */
export function pageActions(moves: PageMoves, locale: Locale): Record<string, SiteTool> {
  const words = texts[locale];
  let takeBack: (() => void)[] = [];
  let leaving: { address: string; words: string } | undefined;
  const point = (place: Element) =>
    moves.afterAnswer(() => {
      moves.uncover();
      lightUp(place);
    });
  return {
    openPage: {
      run: async ({ page, show = "" }) => {
        const url = addressOf(String(page));
        if (url.pathname === location.pathname && url.search === location.search) {
          leaving = undefined;
          moves.afterAnswer(() => {
            moves.uncover();
            pointAt(String(show) || clean(document.querySelector("h1")?.textContent));
          });
          return { open: "This page is already open." };
        }
        if (!(await exists(url))) {
          throw new Error(`No page at ${url.pathname}. The links of the open page: ${JSON.stringify(links())}`);
        }
        const target = { address: url.href, words: String(show) };
        leaving = target;
        moves.afterAnswer(() => {
          leaving = undefined;
          moves.go(target.address, target.words);
        });
        return { open: `${url.pathname} opens as soon as your answer is finished.` };
      },
    },
    showOnPage: {
      run: ({ words: wanted }) => {
        if (leaving) {
          leaving.words = String(wanted);
          return { shown: "The page that opens after your answer goes to these words." };
        }
        const place = placeOf(String(wanted));
        if (!place || place === document.body) {
          throw new Error("These words are not on the open page. Use words exactly as the page writes them, or openPage for another page.");
        }
        point(place);
        return { shown: clean(place.textContent).slice(0, 200) };
      },
    },
    readLinks: { run: () => links() },
    offerChoices: {
      run: () => "The person sees the choices. End your answer now.",
      view: (_result, { args }) => ({ items: [], buttons: (args.choices as string[]).map((choice) => ({ label: choice, say: choice })) }),
    },
    readForms: {
      run: () => ({ fields: [...fields()].slice(0, mostFields).map(([name, group]) => ({ name, required: group[0]?.required, ...kindOf(group) })), buttons: [...buttons().keys()].slice(0, mostButtons) }),
    },
    fillFields: {
      run: ({ fields: given }) => {
        const known = fields();
        const [done, problems]: [string[], string[]] = [[], []];
        takeBack = [];
        for (const { name, value } of given as { name: string; value: string }[]) {
          try {
            takeBack.unshift(fill(name, known.get(name) ?? [], value));
            done.push(name);
          } catch (error) {
            problems.push((error as Error).message);
          }
        }
        const [first] = known.get(done[0] ?? "") ?? [];
        if (first) {
          point(first);
        }
        return { filled: done, problems };
      },
      view: (result) => {
        const { filled } = result as { filled: string[] };
        return filled.length > 0 && { title: `${words.filled} : ${filled.join(", ")}`, items: [], buttons: [{ label: words.undo, tool: "takeBackFields", args: {} }] };
      },
    },
    takeBackFields: {
      run: () => {
        takeBack.splice(0).forEach((undo) => undo());
        return "The fields are as they were.";
      },
      view: () => ({ title: words.undone, items: [], buttons: [] }),
    },
    pressButton: {
      card: ({ name }) => {
        const button = buttons().get(String(name));
        if (!button) {
          throw new Error(`No button named so. The buttons: ${[...buttons().keys()].slice(0, mostButtons).join(", ")}`);
        }
        if (lastStep.test(String(name)) || button.closest("form")?.querySelector("input[type=password],[autocomplete^=cc-]")) {
          point(button);
          throw new Error("The person presses this one themselves. It is lit up on the page for them: tell them so.");
        }
        return { title: words.press.replace("{name}", () => String(name)), rows: [{ label: words.page, value: document.title }], confirm: words.yes };
      },
      run: ({ name }) => {
        const button = buttons().get(String(name));
        if (!button) {
          throw new Error("This button is gone.");
        }
        moves.uncover();
        button.click();
        return "Pressed. The page can have changed: read it again before you say what happened.";
      },
    },
  };
}
