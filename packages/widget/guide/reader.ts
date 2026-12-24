import { readFileSync } from "node:fs";
import { Marked } from "marked";
import { escaped } from "../demo/sites/site.js";
import { pageOf } from "./documents.js";
import type { Guide } from "./documents.js";

export interface Heading {
  depth: number;
  text: string;
  anchor: string;
}

export interface Section {
  heading: string;
  anchor: string;
  text: string;
}

export const plain = (text: string) => text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

const anchorOf = (text: string) => plain(text).replaceAll(/[^a-z0-9]+/g, "-").replaceAll(/^-|-$/g, "");
const bare = (text: string) => text.replaceAll(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replaceAll(/[*`|#>]/g, " ").replaceAll(/\s+/g, " ").trim();

/*
 * The text of a document, with the screenshots that a report names turned into
 * links. Reports write them as a full path, inside or outside a link or
 * backquotes, or as a bare number such as 022.png.
 */
function written(guide: Guide): string {
  const text = readFileSync(guide.path, "utf8").replace(/^---\n[^]*?\n---\n/, "");
  if (!guide.shots) {
    return text;
  }
  const { round, tester } = guide.shots;
  return text
    .replaceAll(/\]\(\/tmp\/wispux\/shots\/(\w+)\/(\d+)\.png\)/g, `](/captures/${round}/$1/$2.png)`)
    .replaceAll(/`?\/tmp\/wispux\/shots\/(\w+)\/(\d+)\.png`?/g, `[$2](/captures/${round}/$1/$2.png)`)
    .replaceAll(/(?<![\w/[])`?(\d{3})\.png`?/g, `[$1](/captures/${round}/${tester}/$1.png)`);
}

export function read(guide: Guide): { html: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const anchor = [anchorOf(bare(text)), headings.filter((heading) => heading.text === bare(text)).length || ""].filter(Boolean).join("-");
        headings.push({ depth, text: bare(text), anchor });
        return `<h${depth} id="${anchor}">${this.parser.parseInline(tokens)}</h${depth}>`;
      },
      table(token) {
        const row = (cells: typeof token.header, tag: string) => `<tr>${cells.map((cell) => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join("")}</tr>`;
        return `<div class="scroll" tabindex="0"><table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((cells) => row(cells, "td")).join("")}</tbody></table></div>`;
      },
      link({ href, tokens }) {
        const text = this.parser.parseInline(tokens);
        if (href.startsWith("/captures/")) {
          return `<a class="shot" href="${escaped(href)}">${text}</a>`;
        }
        if (href.startsWith("#")) {
          return `<a href="${escaped(href)}">${text}</a>`;
        }
        if (/^https?:/.test(href)) {
          return `<a href="${escaped(href)}" target="_blank" rel="noreferrer">${text}</a>`;
        }
        const page = pageOf(guide, href);
        if (page) {
          return `<a href="${escaped(page)}">${text}</a>`;
        }
        return text;
      },
      html({ text }) {
        return escaped(text);
      },
    },
  });
  const html = marked.parse(written(guide), { async: false });
  return { html, headings };
}

/** A document cut at its headings, so that a search leads to the right place in it. */
export function sectionsOf(guide: Guide): Section[] {
  const { headings } = read(guide);
  const sections: Section[] = [{ heading: guide.title, anchor: "", text: guide.about }];
  let isCode = false;
  let next = 0;
  for (const line of written(guide).split("\n")) {
    if (line.startsWith("```")) {
      isCode = !isCode;
    }
    const heading = headings[next];
    if (!isCode && heading && /^#{1,6}\s/.test(line) && bare(line) === heading.text) {
      sections.push({ heading: heading.text, anchor: heading.anchor, text: "" });
      next += 1;
      continue;
    }
    const section = sections.at(-1);
    if (section) {
      section.text += ` ${bare(line)}`;
    }
  }
  return sections;
}
