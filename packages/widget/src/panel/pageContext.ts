import { maxContextualUpdateBytes } from "@usewisp/embed-protocol/contextualUpdate";
import type { ContextFields, PageSnapshot } from "../shared/messages.js";

const maxParts = 6;
const partBytes = maxContextualUpdateBytes - 160;
const encoder = new TextEncoder();

function splitByBytes(text: string): string[] {
  const parts: string[] = [];
  let part = "";
  let bytes = 0;
  for (const character of text) {
    const size = encoder.encode(character).byteLength;
    if (bytes + size > partBytes) {
      parts.push(part);
      part = "";
      bytes = 0;
    }
    part += character;
    bytes += size;
  }
  if (part.trim() !== "") {
    parts.push(part);
  }
  return parts;
}

const notShared = "The End User no longer shares the page they have open. Do not use any page given before as the current one.";

function factsLine(fields: ContextFields): string {
  if (Object.keys(fields).length === 0) {
    return "Facts given by the site: none";
  }
  return `Facts given by the site: ${JSON.stringify(fields)}`;
}

/*
 * The Contextual Updates that describe the page the End User has open. The
 * service gives the model the ten latest, so pages given before can still be
 * among them: a new page takes at most six updates, says that it replaces
 * the earlier ones and names what it does not have. When nothing is shared
 * any more, one update withdraws the earlier pages.
 */
export function pageUpdates(page: PageSnapshot | null, fields: ContextFields, describedBefore: boolean): string[] {
  if (!page && Object.keys(fields).length === 0) {
    if (describedBefore) {
      return [notShared];
    }
    return [];
  }
  const lines: string[] = [factsLine(fields)];
  if (page) {
    lines.push(`Title: ${page.title}`, `Path: ${page.path}`, `Description: ${page.description || "none"}`, `Product data (schema.org): ${page.products || "none"}`, "Text of the page:", page.text || "none");
  }
  const parts = splitByBytes(lines.join("\n"));
  const kept = parts.slice(0, maxParts);
  return kept.map((part, index) => {
    let end = "";
    if (index === maxParts - 1 && parts.length > maxParts) {
      end = "\n[The rest of the page was cut]";
    }
    return `Page the End User has open now, part ${index + 1} of ${kept.length}. It replaces every page and fact given before.\n${part}${end}`;
  });
}
