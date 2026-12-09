import { Parser } from "htmlparser2";
import type { ZipArchive } from "./documentZip.js";

export class XmlTooComplex extends Error {
  constructor() {
    super("The document's XML is nested too deep or holds too many elements");
    this.name = "XmlTooComplex";
  }
}

export interface XmlHandlers {
  open?: (name: string, attributes: Record<string, string>) => void;
  text?: (text: string) => void;
  close?: (name: string) => void;
  done?: () => boolean;
}

class WalkDone extends Error {}

const maxDepth = 256;
const maxElements = 4_000_000;

export function localName(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1);
}

/*
 * Walks an XML part element by element with local names, the namespace
 * prefix dropped. It refuses a part nested deeper than 256 elements or
 * holding more than 4,000,000, so a hostile file cannot make it run long.
 * It stops at the next element once its caller is done. In a cut part, the
 * elements still open at its end are not closed, so the row or cell that the
 * cut splits is left out instead of read with part of its value.
 */
export function walkXml(
  xml: string,
  handlers: XmlHandlers,
  options: { cut?: boolean } = {},
): void {
  let depth = 0;
  let elements = 0;
  let ending = false;
  const parser = new Parser(
    {
      onopentag: (name, attributes) => {
        depth += 1;
        elements += 1;
        if (depth > maxDepth || elements > maxElements) {
          throw new XmlTooComplex();
        }
        if (handlers.done?.()) {
          throw new WalkDone();
        }
        handlers.open?.(localName(name), attributes);
      },
      ontext: (text) => handlers.text?.(text),
      onclosetag: (name, implied) => {
        depth -= 1;
        if (!(options.cut && ending && implied)) {
          handlers.close?.(localName(name));
        }
      },
    },
    { xmlMode: true, decodeEntities: true },
  );
  try {
    parser.write(xml);
    ending = true;
    parser.end();
  } catch (error) {
    if (!(error instanceof WalkDone)) {
      throw error;
    }
  }
}

export function partText(
  archive: ZipArchive,
  path: string,
): string | undefined {
  return archive.read(path)?.toString("utf8");
}

export interface ContentText {
  text: string;
  cut: boolean;
}

/*
 * The text of a content part (a sheet, a slide, the body of a Word file),
 * only its start when the part unpacks past the archive's limits. A
 * character that the cut splits is left out.
 */
export function contentText(
  archive: ZipArchive,
  path: string,
): ContentText | undefined {
  const part = archive.readStart(path);
  if (!part) {
    return undefined;
  }
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  return { text: decoder.decode(part.bytes, { stream: part.cut }), cut: part.cut };
}

export function resolvedPath(fromPart: string, target: string): string {
  if (target.startsWith("/")) {
    return target.slice(1);
  }
  const segments = fromPart.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") {
      segments.pop();
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

function relationshipsPath(part: string): string {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
}

export interface Relationship {
  type: string;
  target: string;
}

/*
 * The relationships of a part, by ID, each target resolved against the part
 * itself. External targets (links) are left out.
 */
export function relationshipsOf(
  archive: ZipArchive,
  part: string,
): Map<string, Relationship> {
  const relationships = new Map<string, Relationship>();
  const xml = partText(archive, relationshipsPath(part));
  if (xml === undefined) {
    return relationships;
  }
  walkXml(xml, {
    open: (name, attributes) => {
      const {
        Id: id,
        Type: type,
        Target: target,
        TargetMode: mode,
      } = attributes;
      if (
        name === "Relationship" &&
        id &&
        type &&
        target &&
        mode !== "External"
      ) {
        relationships.set(id, { type, target: resolvedPath(part, target) });
      }
    },
  });
  return relationships;
}

export function mainPart(archive: ZipArchive, fallback: string): string {
  for (const relationship of relationshipsOf(archive, "").values()) {
    if (relationship.type.endsWith("/officeDocument")) {
      return relationship.target;
    }
  }
  return fallback;
}
