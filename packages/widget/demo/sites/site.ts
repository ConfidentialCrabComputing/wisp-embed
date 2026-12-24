import type { Presentation } from "@usewisp/embed-protocol/installation";
import type { Business, Collections } from "../../../connector/node/business.js";
import { pictureAddress } from "../../../connector/src/office/view.js";

export interface DemoPage {
  title: string;
  description: string;
  body: string;
  data?: object;
}

export interface DemoSite {
  key: string;
  port: number;
  name: string;
  about: string;
  /** The address its e-mails come from. */
  mailbox: string;
  fonts: string[];
  header: string;
  footer: string;
  business: Business;
  pages: (data: Collections) => Record<string, DemoPage>;
  look: Partial<Presentation> & Pick<Presentation, "displayName" | "format">;
  rules: string;
  /** What the page tells the Assistant about this very moment, such as whether the business is open. */
  facts?: () => Record<string, string>;
  /** The questions to suggest on a page. Without any, the ones of the look stay. */
  questions?: (path: string, data: Collections) => { en: string[]; fr: string[] } | undefined;
  knowledge: Record<string, string>;
}

export function list<T>(items: readonly T[], draw: (item: T, index: number) => string): string {
  return items.map(draw).join("");
}

/** Text that people write in a back office is shown as text, never as HTML. */
export function escaped(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

export function photo(name: string, alt: string, className = ""): string {
  return `<img src="${pictureAddress(name)}" alt="${escaped(alt)}" class="${className}" loading="lazy">`;
}
