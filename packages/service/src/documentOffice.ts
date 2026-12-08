import { SegmentCollector } from "./documentText.js";
import type { DocumentText } from "./documentText.js";
import {
  contentText,
  mainPart,
  partText,
  relationshipsOf,
  walkXml,
} from "./documentXml.js";
import type { ContentText } from "./documentXml.js";
import type { ZipArchive } from "./documentZip.js";

export type OfficeKind = "docx" | "xlsx" | "pptx";

const skippedElements = new Set(["Fallback", "tabs", "tabLst"]);

const maxColumns = 16_384;

export interface OfficeText {
  document: DocumentText;
  pageCount: number | undefined;
}

/*
 * The text of WordprocessingML or DrawingML content: runs joined, a tab for
 * w:tab and between table cells, a line per paragraph, break and table row,
 * so a table row stays on one line.
 * Deleted text (w:delText), field codes (w:instrText) and the fallback copy of
 * alternate content are left out, so nothing is read twice, and so are the
 * tab stops a paragraph defines (w:tabs, a:tabLst), which are not tabs.
 */
function paragraphText(xml: string, budget: SegmentCollector): void {
  let inText = false;
  let skipped = 0;
  let cells = 0;
  walkXml(xml, {
    done: () => budget.full,
    open: (name) => {
      if (skipped > 0 || skippedElements.has(name)) {
        skipped += 1;
        return;
      }
      if (name === "t") {
        inText = true;
      } else if (name === "tc") {
        cells += 1;
      } else if (name === "tab") {
        budget.add("\t");
      } else if (name === "br" || name === "cr") {
        budget.add("\n");
      }
    },
    text: (text) => {
      if (inText && skipped === 0) {
        budget.add(text);
      }
    },
    close: (name) => {
      if (skipped > 0) {
        skipped -= 1;
        return;
      }
      if (name === "t") {
        inText = false;
      } else if (name === "p" && cells > 0) {
        budget.add(" ");
      } else if (name === "p" || name === "tr") {
        budget.add("\n");
      } else if (name === "tc") {
        cells -= 1;
        budget.add("\t");
      }
    },
  });
}

function wordText(archive: ZipArchive, budget: SegmentCollector): OfficeText {
  const body = contentText(archive, mainPart(archive, "word/document.xml"));
  if (body === undefined) {
    throw new Error("The document has no main part");
  }
  paragraphText(body.text, budget);
  if (body.cut) {
    budget.stop();
  }
  return { document: budget.result(), pageCount: undefined };
}

function columnIndex(reference: string): number | undefined {
  const letters = /^[A-Z]+/.exec(reference)?.[0];
  if (!letters || letters.length > 3) {
    return undefined;
  }
  const index =
    [...letters].reduce(
      (total, letter) => total * 26 + letter.charCodeAt(0) - 64,
      0,
    ) - 1;
  if (index >= maxColumns) {
    return undefined;
  }
  return index;
}

function csvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function sharedStrings(archive: ZipArchive, workbook: string): string[] {
  const strings: string[] = [];
  const target = [...relationshipsOf(archive, workbook).values()].find(
    (relationship) => relationship.type.endsWith("/sharedStrings"),
  )?.target;
  const xml = target && partText(archive, target);
  if (!xml) {
    return strings;
  }
  let current: string[] | undefined;
  let inText = false;
  let phonetic = 0;
  walkXml(xml, {
    open: (name) => {
      if (name === "si") {
        current = [];
      } else if (name === "rPh") {
        phonetic += 1;
      } else if (name === "t") {
        inText = true;
      }
    },
    text: (text) => {
      if (inText && phonetic === 0) {
        current?.push(text);
      }
    },
    close: (name) => {
      if (name === "si") {
        strings.push((current ?? []).join(""));
        current = undefined;
      } else if (name === "rPh") {
        phonetic -= 1;
      } else if (name === "t") {
        inText = false;
      }
    },
  });
  return strings;
}

function cellValue(
  type: string | undefined,
  raw: string,
  strings: string[],
): string {
  if (type === "s") {
    return strings[Number(raw)] ?? "";
  }
  if (type === "b") {
    return (raw === "1" && "TRUE") || "FALSE";
  }
  return raw;
}

function sheetRows(sheet: ContentText, strings: string[], budget: SegmentCollector): void {
  let row: string[] = [];
  let cell:
    { column: number; type: string | undefined; parts: string[] } | undefined;
  let inValue = false;
  walkXml(sheet.text, {
    done: () => budget.full,
    open: (name, attributes) => {
      if (name === "row") {
        row = [];
      } else if (name === "c") {
        cell = {
          column: columnIndex(attributes.r ?? "") ?? row.length,
          type: attributes.t,
          parts: [],
        };
      } else if (name === "v" || name === "t") {
        inValue = true;
      }
    },
    text: (text) => {
      if (inValue) {
        cell?.parts.push(text);
      }
    },
    close: (name) => {
      if (name === "v" || name === "t") {
        inValue = false;
      } else if (name === "c" && cell) {
        while (row.length < cell.column) {
          row.push("");
        }
        row[cell.column] = csvField(
          cellValue(cell.type, cell.parts.join(""), strings),
        );
        cell = undefined;
      } else if (name === "row" && row.some((value) => value !== "")) {
        budget.add(`${row.join(",")}\n`);
      }
    },
  }, { cut: sheet.cut });
}

function excelText(archive: ZipArchive, budget: SegmentCollector): OfficeText {
  const workbook = mainPart(archive, "xl/workbook.xml");
  const xml = partText(archive, workbook);
  if (xml === undefined) {
    throw new Error("The workbook has no main part");
  }
  const relationships = relationshipsOf(archive, workbook);
  const sheets: { name: string; part: string }[] = [];
  walkXml(xml, {
    open: (name, attributes) => {
      const id = attributes["r:id"];
      const part = id && relationships.get(id)?.target;
      if (name === "sheet" && part) {
        sheets.push({ name: attributes.name ?? "", part });
      }
    },
  });
  const strings = sharedStrings(archive, workbook);
  for (const sheet of sheets) {
    if (budget.full) {
      break;
    }
    const sheetXml = contentText(archive, sheet.part);
    if (sheetXml === undefined) {
      continue;
    }
    budget.start(`Sheet ${sheet.name}`);
    sheetRows(sheetXml, strings, budget);
    if (sheetXml.cut) {
      budget.stop();
    }
  }
  return { document: budget.result(), pageCount: sheets.length };
}

function slideNotes(archive: ZipArchive, slide: string): string | undefined {
  const notes = [...relationshipsOf(archive, slide).values()].find(
    (relationship) => relationship.type.endsWith("/notesSlide"),
  )?.target;
  const xml = notes && partText(archive, notes);
  if (!xml) {
    return undefined;
  }
  const budget = new SegmentCollector();
  paragraphText(xml, budget);
  return budget
    .result()
    .segments.map((segment) => segment.text)
    .join("\n");
}

function slidesText(archive: ZipArchive, budget: SegmentCollector): OfficeText {
  const presentation = mainPart(archive, "ppt/presentation.xml");
  const xml = partText(archive, presentation);
  if (xml === undefined) {
    throw new Error("The presentation has no main part");
  }
  const relationships = relationshipsOf(archive, presentation);
  const slides: string[] = [];
  walkXml(xml, {
    open: (name, attributes) => {
      const id = attributes["r:id"];
      const part = id && relationships.get(id)?.target;
      if (name === "sldId" && part) {
        slides.push(part);
      }
    },
  });
  for (const [index, slide] of slides.entries()) {
    if (budget.full) {
      break;
    }
    const slideXml = contentText(archive, slide);
    if (slideXml === undefined) {
      continue;
    }
    budget.start(`Slide ${index + 1}`);
    paragraphText(slideXml.text, budget);
    if (slideXml.cut) {
      budget.stop();
    }
    if (budget.full) {
      break;
    }
    const notes = slideNotes(archive, slide);
    if (notes) {
      budget.add(`Notes:\n${notes}\n`);
    }
  }
  return { document: budget.result(), pageCount: slides.length };
}

const readers: Record<
  OfficeKind,
  (archive: ZipArchive, budget: SegmentCollector) => OfficeText
> = {
  docx: wordText,
  xlsx: excelText,
  pptx: slidesText,
};

export function officeText(
  kind: OfficeKind,
  archive: ZipArchive,
  budget = new SegmentCollector(),
): OfficeText {
  return readers[kind](archive, budget);
}
