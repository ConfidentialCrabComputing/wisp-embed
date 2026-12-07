export const maxDocumentCharacters = 400_000;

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
    .replace(/ +\t/g, "\t")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/*
 * Collects a document's text as the segments its reader names (a page, a
 * sheet, a slide), up to a number of characters for the whole document.
 * Past the limit it keeps nothing more and remembers that it cut, so a reader
 * can stop early. The labels come from the reader, never from the file's
 * text, so a cut can trust them.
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

  start(label?: string): void {
    this.current = { text: "" };
    if (label !== undefined) {
      this.current.label = label;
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
      segment.text += text.slice(0, room);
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

export function hasText(document: DocumentText): boolean {
  return document.segments.some((segment) => segment.text.trim() !== "");
}
