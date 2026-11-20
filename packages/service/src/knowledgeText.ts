import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { Parser } from "htmlparser2";
import type { Nodes, RootContent } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { chunkCharacters, markdownChunks } from "./knowledgeMarkdownChunks.js";

export const knowledgeMediaTypes = ["text/plain", "text/markdown", "text/html"] as const;

export type KnowledgeMediaType = (typeof knowledgeMediaTypes)[number];

export interface Section {
  headingPath: string[];
  paragraphs: string[];
}

interface Heading {
  depth: number;
  text: string;
}

const skippedElements = new Set(["script", "style", "noscript", "template", "head", "svg", "math", "iframe", "object", "embed", "canvas"]);

const blockElements = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody", "tfoot", "thead", "tr", "ul",
]);

const cellElements = new Set(["td", "th"]);

function headingLevel(name: string): number {
  return Number(/^h([1-6])$/.exec(name)?.[1] ?? 0);
}

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface SectionCollector {
  heading: (depth: number, text: string) => void;
  paragraph: (text: string) => void;
  completed: () => Section[];
  finish: () => Section[];
}

function sectionCollector(): SectionCollector {
  const done: Section[] = [];
  let current: Section = { headingPath: [], paragraphs: [] };
  let headings: Heading[] = [];
  const close = () => {
    if (current.paragraphs.length > 0) {
      done.push(current);
    }
  };
  return {
    heading: (depth, text) => {
      const title = clean(text);
      if (!title) {
        return;
      }
      close();
      headings = [...headings.filter((heading) => heading.depth < depth), { depth, text: title }];
      current = { headingPath: headings.map((heading) => heading.text), paragraphs: [] };
    },
    paragraph: (text) => {
      const paragraph = clean(text);
      if (paragraph) {
        current.paragraphs.push(paragraph);
      }
    },
    completed: () => {
      close();
      current = { headingPath: current.headingPath, paragraphs: [] };
      return done.splice(0);
    },
    finish: () => {
      close();
      current = { headingPath: [], paragraphs: [] };
      return done.splice(0);
    },
  };
}

/*
 * Reads HTML into a collector: the content of every element but scripts,
 * styles and other non-content elements, entities decoded, comments and
 * attributes dropped. Headings h1 to h6 open sections, whatever they wrap;
 * block elements and line breaks end paragraphs, and table cells are kept
 * apart by a space.
 */
function htmlReader(collector: SectionCollector): { write: (html: string) => void; end: () => void } {
  let skipped = 0;
  let headingDepth = 0;
  let buffer = "";
  const flush = () => {
    if (headingDepth > 0) {
      buffer += " ";
      return;
    }
    collector.paragraph(buffer);
    buffer = "";
  };
  const parser = new Parser({
    onopentag: (name) => {
      if (skippedElements.has(name)) {
        skipped += 1;
        return;
      }
      const level = headingLevel(name);
      if (level > 0 && skipped === 0 && headingDepth === 0) {
        flush();
        headingDepth = level;
        return;
      }
      if (blockElements.has(name)) {
        flush();
      }
    },
    ontext: (text) => {
      if (skipped === 0) {
        buffer += text;
      }
    },
    onclosetag: (name) => {
      if (skippedElements.has(name)) {
        skipped = Math.max(0, skipped - 1);
        return;
      }
      if (headingLevel(name) > 0 && headingDepth > 0) {
        collector.heading(headingDepth, buffer);
        headingDepth = 0;
        buffer = "";
        return;
      }
      if (cellElements.has(name)) {
        buffer += " ";
      }
      if (blockElements.has(name)) {
        flush();
      }
    },
  });
  return {
    write: (html) => parser.write(html),
    end: () => {
      parser.end();
      flush();
    },
  };
}

function htmlSections(html: string): Section[] {
  const collector = sectionCollector();
  const reader = htmlReader(collector);
  reader.write(html);
  reader.end();
  return collector.finish();
}

function inlineHTML(html: string): string {
  const text = htmlSections(html)
    .flatMap((section) => [...section.headingPath, ...section.paragraphs])
    .join(" ");
  const tag = /^<\/?([a-zA-Z][a-zA-Z0-9]*)/.exec(html.trim())?.[1]?.toLowerCase() ?? "";
  if (blockElements.has(tag) || headingLevel(tag) > 0) {
    return ` ${text} `;
  }
  return text;
}

function pushChildren<T>(pending: T[], children: T[]): void {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    pending.push(children[index] as T);
  }
}

function inlineText(root: Nodes): string {
  const parts: string[] = [];
  const pending: Nodes[] = [root];
  let node = pending.pop();
  while (node) {
    if (node.type === "html") {
      parts.push(inlineHTML(node.value));
    } else if (node.type === "break") {
      parts.push(" ");
    } else if ("value" in node) {
      parts.push(node.value);
    } else if (node.type === "image" || node.type === "imageReference") {
      parts.push(node.alt ?? "");
    } else if ("children" in node) {
      pushChildren<Nodes>(pending, node.children);
    }
    node = pending.pop();
  }
  return parts.join("");
}

function blockParagraphs(root: RootContent, paragraph: (text: string) => void): void {
  const pending: RootContent[] = [root];
  let node = pending.pop();
  while (node) {
    if (node.type === "list" || node.type === "blockquote" || node.type === "listItem" || node.type === "footnoteDefinition") {
      pushChildren<RootContent>(pending, node.children);
    } else {
      paragraph(inlineText(node));
    }
    node = pending.pop();
  }
}

const blankLine = /\n[^\S\n]*\n/g;

async function* markdownSections(markdown: string): AsyncGenerator<Section> {
  const collector = sectionCollector();
  const chunks = markdownChunks(markdown);
  for (const [index, chunk] of chunks.entries()) {
    for (const node of fromMarkdown(chunk).children) {
      if (node.type === "heading") {
        collector.heading(node.depth, inlineText(node));
        continue;
      }
      blockParagraphs(node, collector.paragraph);
    }
    if (index < chunks.length - 1) {
      yield* collector.completed();
      await yieldToEventLoop();
    }
  }
  yield* collector.finish();
}

async function* htmlStream(html: string): AsyncGenerator<Section> {
  const collector = sectionCollector();
  const reader = htmlReader(collector);
  for (let start = 0; start < html.length; start += chunkCharacters) {
    reader.write(html.slice(start, start + chunkCharacters));
    if (start + chunkCharacters < html.length) {
      yield* collector.completed();
      await yieldToEventLoop();
    }
  }
  reader.end();
  yield* collector.finish();
}

async function* plainSections(text: string): AsyncGenerator<Section> {
  const collector = sectionCollector();
  let start = 0;
  while (start < text.length) {
    blankLine.lastIndex = start + chunkCharacters;
    const end = blankLine.exec(text)?.index ?? text.length;
    for (const paragraph of text.slice(start, end).split(blankLine)) {
      collector.paragraph(paragraph);
    }
    start = end;
    if (start < text.length) {
      yield* collector.completed();
      await yieldToEventLoop();
    }
  }
  yield* collector.finish();
}

export async function* reduceToSections(mediaType: KnowledgeMediaType, content: string): AsyncGenerator<Section> {
  const text = content.replace(/\r\n?/g, "\n");
  if (mediaType === "text/markdown") {
    yield* markdownSections(text);
    return;
  }
  if (mediaType === "text/html") {
    yield* htmlStream(text);
    return;
  }
  yield* plainSections(text);
}
