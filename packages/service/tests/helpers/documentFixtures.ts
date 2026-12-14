import { deflateRawSync } from "node:zlib";

interface ZipPart {
  name: string;
  data: Buffer;
  method: 0 | 8;
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function zipOf(
  files: Record<string, string | Buffer>,
  options: { stored?: boolean; flags?: number } = {},
): Buffer {
  let method: 0 | 8 = 8;
  if (options.stored) {
    method = 0;
  }
  const parts: ZipPart[] = Object.entries(files).map(([name, content]) => ({ name, data: Buffer.from(content), method }));
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const part of parts) {
    const packed =
      (part.method === 8 && deflateRawSync(part.data)) || part.data;
    const name = Buffer.from(part.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(options.flags ?? 0, 6);
    local.writeUInt16LE(part.method, 8);
    local.writeUInt32LE(crc32(part.data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(part.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(options.flags ?? 0, 8);
    central.writeUInt16LE(part.method, 10);
    central.writeUInt32LE(crc32(part.data), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(part.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const rootRelationships = (target: string) =>
  `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="${target}"/></Relationships>`;

export function docxOf(body: string): Buffer {
  return zipOf({
    "_rels/.rels": rootRelationships("word/document.xml"),
    "word/document.xml": `<?xml version="1.0"?><w:document xmlns:w="w" xmlns:mc="mc"><w:body>${body}</w:body></w:document>`,
  });
}

export function xlsxOf(
  sheets: { name: string; xml: string }[],
  shared: string[],
): Buffer {
  const files: Record<string, string> = {
    "_rels/.rels": rootRelationships("xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns:r="r"><sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="x/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rS" Type="x/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst>${shared.map((text) => `<si><t>${text}</t></si>`).join("")}</sst>`,
  };
  for (const [index, sheet] of sheets.entries()) {
    files[`xl/worksheets/sheet${index + 1}.xml`] =
      `<worksheet><sheetData>${sheet.xml}</sheetData></worksheet>`;
  }
  return zipOf(files);
}

export function pptxOf(slides: { text: string; notes?: string }[]): Buffer {
  const files: Record<string, string> = {
    "_rels/.rels": rootRelationships("ppt/presentation.xml"),
    "ppt/presentation.xml": `<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": `<Relationships>${slides.map((_, index) => `<Relationship Id="rId${index + 1}" Type="x/slide" Target="slides/slide${index + 1}.xml"/>`).join("")}</Relationships>`,
  };
  for (const [index, slide] of slides.entries()) {
    const number = index + 1;
    files[`ppt/slides/slide${number}.xml`] =
      `<p:sld xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${slide.text}</a:t></a:r></a:p></p:sld>`;
    if (slide.notes) {
      files[`ppt/slides/_rels/slide${number}.xml.rels`] =
        `<Relationships><Relationship Id="rN" Type="x/notesSlide" Target="../notesSlides/notesSlide${number}.xml"/></Relationships>`;
      files[`ppt/notesSlides/notesSlide${number}.xml`] =
        `<p:notes xmlns:p="p" xmlns:a="a"><a:p><a:r><a:t>${slide.notes}</a:t></a:r></a:p></p:notes>`;
    }
  }
  return zipOf(files);
}

/*
 * A minimal PDF with one page per entry, each showing its text with the
 * standard Helvetica font, a line per line of text, or nothing for an empty
 * string, with a correct
 * cross-reference table.
 */
export function pdfOf(pages: string[]): Buffer {
  const objects: string[] = [];
  const pageIDs = pages.map((_, index) => 4 + index * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIDs.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  for (const [index, text] of pages.entries()) {
    const pageID = pageIDs[index] ?? 0;
    let stream = "";
    if (text) {
      const lines = text.split("\n").map((line) => `(${line}) Tj 0 -14 Td`);
      stream = `BT /F1 12 Tf 72 720 Td ${lines.join(" ")} ET`;
    }
    objects[pageID] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageID + 1} 0 R >>`;
    objects[pageID + 1] =
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  }
  return pdfFile(objects);
}

/*
 * A one-page PDF with a Latin line in Helvetica and a Japanese line in a
 * font that is not embedded and maps its codes through the predefined
 * UniJIS-UCS2-H CMap, as many Japanese office PDFs do.
 */
export function cjkPdfOf(latin: string, japanese: string): Buffer {
  const codes = [...japanese].map((character) => (character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")).join("");
  const stream = `BT /F1 12 Tf 72 720 Td (${latin}) Tj 0 -14 Td /F2 12 Tf <${codes}> Tj ET`;
  const objects: string[] = [];
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = "<< /Type /Pages /Kids [7 0 R] /Count 1 >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  objects[4] = "<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>";
  objects[5] = "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 6 0 R >>";
  objects[6] = "<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>";
  objects[7] = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 8 0 R >>";
  objects[8] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  return pdfFile(objects);
}

function pdfFile(objects: string[]): Buffer {
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id += 1) {
    offsets[id] = body.length;
    body += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = body.length;
  body += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id += 1) {
    body += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}
