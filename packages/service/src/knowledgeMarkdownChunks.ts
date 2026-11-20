import { isHighSurrogate } from "./knowledgeSplit.js";

export const chunkCharacters = 64 * 1024;

const maxChunkCharacters = 8 * chunkCharacters;

type Container = "quote" | "list" | "";

type BlockKind = "fence" | "html" | "htmlUntilBlank";

interface LineShape {
  prefix: string;
  content: string;
  container: Container;
  placed: boolean;
}

interface OpenBlock {
  kind: BlockKind;
  opener: string;
  closer: string;
  prefix: string;
  container: Container;
}

const containerMarker = / *(?:(?:[-*+]|\d{1,9}[.)]) +|> ?)/y;

const fenceMarker = /^(`{3,}|~{3,})(.*)$/;

const setextUnderline = /^ {0,3}(?:=+|-+)[ \t]*$/;

const atxHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/;

const htmlBlocks: { start: RegExp; opener: string; closer: string; kind: BlockKind }[] = [
  { start: /^<script(?:\s|>|$)/i, opener: "<script>", closer: "</script>", kind: "html" },
  { start: /^<pre(?:\s|>|$)/i, opener: "<pre>", closer: "</pre>", kind: "html" },
  { start: /^<style(?:\s|>|$)/i, opener: "<style>", closer: "</style>", kind: "html" },
  { start: /^<textarea(?:\s|>|$)/i, opener: "<textarea>", closer: "</textarea>", kind: "html" },
  { start: /^<!--/, opener: "<!--", closer: "-->", kind: "html" },
  { start: /^<\?/, opener: "<?", closer: "?>", kind: "html" },
  { start: /^<!\[CDATA\[/, opener: "<![CDATA[", closer: "]]>", kind: "html" },
  { start: /^<![a-z]/i, opener: "<!A", closer: ">", kind: "html" },
  {
    start:
      /^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t>]|\/>|$)/i,
    opener: "<div>",
    closer: "",
    kind: "htmlUntilBlank",
  },
];

function lineShape(line: string): LineShape {
  let container: Container = "";
  let index = 0;
  containerMarker.lastIndex = 0;
  let found = containerMarker.exec(line);
  while (found) {
    if (found[0].includes(">")) {
      container = "quote";
    } else if (container === "") {
      container = "list";
    }
    index = containerMarker.lastIndex;
    found = containerMarker.exec(line);
  }
  while (line.charCodeAt(index) === 0x20) {
    index += 1;
  }
  return { prefix: line.slice(0, index), content: line.slice(index), container, placed: container !== "" || index <= 3 };
}

function continuation(prefix: string): string {
  return prefix.replace(/[-*+]|\d{1,9}[.)]/g, (marker) => " ".repeat(marker.length));
}

function opens(shape: LineShape, line: string): OpenBlock | undefined {
  if (!shape.placed) {
    return undefined;
  }
  const place = { prefix: shape.prefix, container: shape.container };
  const fence = fenceMarker.exec(shape.content);
  const marker = fence?.[1] ?? "";
  if (marker !== "" && !(marker.startsWith("`") && (fence?.[2] ?? "").includes("`"))) {
    return { kind: "fence", opener: marker, closer: marker, ...place };
  }
  const html = htmlBlocks.find((block) => block.start.test(shape.content));
  if (!html || (html.closer !== "" && line.toLowerCase().includes(html.closer))) {
    return undefined;
  }
  return { kind: html.kind, opener: html.opener, closer: html.closer, ...place };
}

function closes(block: OpenBlock, shape: LineShape, line: string): boolean {
  if (block.kind === "htmlUntilBlank") {
    return shape.content.trim() === "";
  }
  if (block.kind === "html") {
    return line.toLowerCase().includes(block.closer);
  }
  const fence = fenceMarker.exec(shape.content);
  const marker = fence?.[1] ?? "";
  if (!marker.startsWith(block.opener.charAt(0)) || marker.length < block.opener.length || (fence?.[2] ?? "").trim() !== "") {
    return false;
  }
  if (block.container === "list") {
    return shape.container === "" && shape.prefix.length >= block.prefix.length && shape.prefix.length <= block.prefix.length + 3;
  }
  return shape.placed && shape.container === block.container;
}

function leaves(block: OpenBlock, line: string): boolean {
  if (line.trim() === "" || block.container === "") {
    return false;
  }
  if (block.container === "quote") {
    return !/^ {0,3}>/.test(line);
  }
  return !/^\s/.test(line);
}

function bounded(text: string, size: number): number {
  if (isHighSurrogate(text.charCodeAt(size - 1))) {
    return size - 1;
  }
  return size;
}

function lineSlices(line: string): string[] {
  const slices: string[] = [];
  let rest = line;
  while (rest.length > maxChunkCharacters) {
    let cut = rest.lastIndexOf(" ", maxChunkCharacters);
    if (cut <= 0) {
      cut = bounded(rest, maxChunkCharacters);
    }
    slices.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  slices.push(rest);
  return slices;
}

function verbatim(slice: string, block: OpenBlock | undefined): string {
  if (block && block.kind !== "fence") {
    return `${block.opener}\n${slice}\n${block.closer}\n`;
  }
  const longestRun = (slice.match(/~+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0);
  const fence = "~".repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${slice}\n${fence}\n`;
}

/*
 * Cuts Markdown, with line feeds only, into chunks of about chunkCharacters,
 * each ending at a blank line followed by an unindented line, outside fenced
 * code and outside an HTML block that a blank line does not end (script, pre,
 * style, textarea, comment, processing instruction, CDATA, declaration), so a
 * list item's later paragraphs stay with it and the parser never holds the
 * tree of a whole 5 MiB file and the event loop runs between chunks. A block
 * opened in a list item or a quote ends with its container, and a fence there
 * closes only at its own indentation. Headings, paragraphs, lists and blocks
 * stay whole; a link reference defined in another chunk loses its target,
 * never its text. Without a blank line, a chunk is cut at a line end past
 * twice the chunk size outside any block, HTML ones ending at a blank line
 * included (never just before a Setext underline), and any chunk at a line
 * end past maxChunkCharacters, an open block being closed and opened again,
 * with its container, around the cut. A single longer line is sliced, at a
 * space where it can, each slice parsed alone: verbatim in a fence no slice
 * can close, or inside the open HTML block; such a heading keeps its first
 * maxChunkCharacters. No input keeps the parser on more than
 * maxChunkCharacters, and every line is read in linear time.
 */
export function markdownChunks(markdown: string): string[] {
  const chunks: string[] = [];
  let start = 0;
  let position = 0;
  let block: OpenBlock | undefined;
  let reopen = "";
  const cut = (until: number) => {
    if (until > start || reopen !== "") {
      let chunk = `${reopen}${markdown.slice(start, until)}`;
      reopen = "";
      if (block && until < markdown.length) {
        chunk += `${continuation(block.prefix)}${block.closer}\n`;
        reopen = `${block.prefix}${block.opener}\n`;
      }
      chunks.push(chunk);
    }
    start = until;
  };
  while (position < markdown.length) {
    let end = markdown.indexOf("\n", position);
    if (end === -1) {
      end = markdown.length;
    }
    const line = markdown.slice(position, end);
    if (block && leaves(block, line)) {
      block = undefined;
      reopen = "";
    }
    const shape = lineShape(line);
    if (line.length > maxChunkCharacters) {
      cut(position);
      const opened = opens(shape, line);
      if (!block && atxHeading.test(line)) {
        chunks.push(`${line.slice(0, bounded(line, maxChunkCharacters))}\n`);
      } else {
        for (const slice of lineSlices(line)) {
          chunks.push(verbatim(slice, block ?? opened));
        }
      }
      if (block && block.kind !== "fence" && closes(block, shape, line)) {
        block = undefined;
      }
      block = block ?? opened;
      reopen = "";
      if (block) {
        reopen = `${block.prefix}${block.opener}\n`;
      }
      position = end + 1;
      start = position;
      continue;
    }
    if (!block) {
      block = opens(shape, line);
    } else if (closes(block, shape, line)) {
      block = undefined;
    }
    position = end + 1;
    const length = position - start;
    let nextEnd = markdown.indexOf("\n", position);
    if (nextEnd === -1) {
      nextEnd = markdown.length;
    }
    const atBlank = line.trim() === "" && !block && length >= chunkCharacters && !/^\s/.test(markdown.slice(position, nextEnd));
    const pastLineCut = !block && length >= 2 * chunkCharacters && !setextUnderline.test(markdown.slice(position, nextEnd));
    if (atBlank || pastLineCut || length >= maxChunkCharacters) {
      cut(position);
    }
  }
  cut(markdown.length);
  return chunks;
}
