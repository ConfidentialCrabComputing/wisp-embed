export const maxDocumentCharacters = 400_000;

export const maxDocumentSegments = 1000;

export const maxLabelCharacters = 100;

export interface TextSegment {
  label?: string;
  text: string;
}

export interface DocumentText {
  segments: TextSegment[];
  cut: boolean;
}

function tidy(text: string): string {
  return text
    .replace(/(?<! ) +\t/g, "\t")
    .replace(/(?<![ \t])[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/*
 * The first length UTF-16 units of a text, less a high surrogate that the
 * cut would leave without its pair.
 */
export function startOf(text: string, length: number): string {
  const start = text.slice(0, length);
  const last = start.charCodeAt(start.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    return start.slice(0, -1);
  }
  return start;
}

function labelOf(label: string): string {
  return [...label.replace(/\s+/g, " ").trim()].slice(0, maxLabelCharacters).join("");
}

/*
 * Collects a document's text as the segments its reader names (a page, a
 * sheet, a slide), up to a number of characters for the whole document,
 * labels included, and up to 1,000 segments. Past a limit it keeps nothing
 * more and remembers that it cut, so a reader can stop early. A reader that
 * keeps only the start of a part stops the collector, so the document is cut
 * there. A label is one line of at most 100 characters; a sheet's name comes
 * from the file.
 */
export class SegmentCollector {
  private readonly segments: TextSegment[] = [];
  private current: TextSegment | undefined;
  private length = 0;
  private cutAt = false;

  constructor(private readonly limit: number = maxDocumentCharacters) {}

  get full(): boolean {
    return this.cutAt;
  }

  stop(): void {
    this.cutAt = true;
  }

  start(label?: string): void {
    if (this.cutAt) {
      return;
    }
    if (this.segments.length >= maxDocumentSegments) {
      this.cutAt = true;
      return;
    }
    this.current = { text: "" };
    if (label !== undefined) {
      const line = labelOf(label);
      if (line.length > this.limit - this.length) {
        this.cutAt = true;
        return;
      }
      this.length += line.length;
      this.current.label = line;
    }
    this.segments.push(this.current);
  }

  add(text: string): void {
    if (this.cutAt || text.length === 0) {
      return;
    }
    if (!this.current) {
      this.start();
    }
    const segment = this.current as TextSegment;
    const room = this.limit - this.length;
    if (text.length > room) {
      segment.text += startOf(text, room);
      this.length = this.limit;
      this.cutAt = true;
      return;
    }
    segment.text += text;
    this.length += text.length;
  }

  result(): DocumentText {
    const segments = this.segments
      .map((segment) => ({ ...segment, text: tidy(segment.text) }))
      .filter((segment) => segment.text !== "" || segment.label !== undefined);
    return { segments, cut: this.cutAt };
  }
}

/*
 * Whether a document a child process answered stays within the collector's
 * limits, so a child that went wrong cannot make the service store more.
 */
export function withinLimits(document: DocumentText): boolean {
  if (document.segments.length > maxDocumentSegments) {
    return false;
  }
  let characters = 0;
  for (const segment of document.segments) {
    const label = segment.label ?? "";
    if (labelOf(label) !== label) {
      return false;
    }
    characters += label.length + segment.text.length;
  }
  return characters <= maxDocumentCharacters;
}

export function hasText(document: DocumentText): boolean {
  return document.segments.some((segment) => segment.text.trim() !== "");
}
