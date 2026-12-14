import { describe, expect, it } from "vitest";
import { officeText } from "../src/documentOffice.js";
import { readDocument } from "../src/documentRead.js";
import { SegmentCollector } from "../src/documentText.js";
import { walkXml } from "../src/documentXml.js";
import type { ReadDocument } from "../src/documentRead.js";
import { openZip, ZipFailure } from "../src/documentZip.js";
import {
  cjkPdfOf,
  docxOf,
  pdfOf,
  pptxOf,
  xlsxOf,
  zipOf,
} from "./helpers/documentFixtures.js";

const docx =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function segmentsOf(read: ReadDocument) {
  if (read.kind !== "read") {
    throw new Error(`Expected text, got ${read.kind}`);
  }
  return read.document.segments;
}

describe("reading a document's text", () => {
  it("reads a PDF as one segment per page, and a scan or a damaged PDF is unreadable", async () => {
    const read = await readDocument(
      "report.pdf",
      pdfOf(["Revenue grew 12 percent", "Outlook for 2027"]),
    );
    expect(read).toMatchObject({
      kind: "read",
      mediaType: "application/pdf",
      pageCount: 2,
    });
    expect(segmentsOf(read)).toEqual([
      { label: "Page 1", text: "Revenue grew 12 percent" },
      { label: "Page 2", text: "Outlook for 2027" },
    ]);
    expect(await readDocument("scan.pdf", pdfOf(["", ""]))).toEqual({
      kind: "unreadable",
      mediaType: "application/pdf",
    });
    expect(
      await readDocument("broken.pdf", Buffer.from("%PDF-1.4\nnot a pdf")),
    ).toEqual({ kind: "unreadable", mediaType: "application/pdf" });
  });

  it("reads Japanese text whose font is not embedded and maps through a predefined CMap", async () => {
    const mixed = await readDocument("invoice.pdf", cjkPdfOf("Invoice", "こんにちは"));
    expect(segmentsOf(mixed)).toEqual([{ label: "Page 1", text: "Invoice\nこんにちは" }]);
    const japanese = await readDocument("memo.pdf", cjkPdfOf("", "請求書"));
    expect(japanese).toMatchObject({ kind: "read", mediaType: "application/pdf" });
    expect(segmentsOf(japanese)).toEqual([{ label: "Page 1", text: "請求書" }]);
  });

  it("reads Word paragraphs, tabs and tables, without deleted text or the fallback copy", async () => {
    const body =
      "<w:p><w:r><w:t>Hello</w:t><w:tab/><w:t>world</w:t></w:r></w:p>" +
      '<w:p><w:r><w:delText>gone</w:delText><w:t xml:space="preserve">kept &amp; shown</w:t></w:r></w:p>' +
      "<mc:AlternateContent><mc:Choice><w:p><w:r><w:t>choice</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>fallback</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>" +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>";
    const read = await readDocument("memo.docx", docxOf(body));
    expect(read).toMatchObject({ kind: "read", mediaType: docx });
    const [segment] = segmentsOf(read);
    expect(segment?.label).toBeUndefined();
    expect(segment?.text).toContain("Hello\tworld");
    expect(segment?.text).toContain("kept & shown");
    expect(segment?.text).toContain("choice");
    expect(segment?.text).not.toContain("gone");
    expect(segment?.text).not.toContain("fallback");
    expect(segment?.text).toContain("A1	B1");
  });

  it("reads Excel sheets as CSV with shared, inline and boolean cells and gaps kept", async () => {
    const sheet =
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1"><v>42</v></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>say "hi", ok</t></is></c><c r="B2" t="b"><v>1</v></c></row>';
    const read = await readDocument(
      "budget.xlsx",
      xlsxOf([{ name: "Q1", xml: sheet }], ["Name"]),
    );
    expect(read).toMatchObject({ kind: "read", pageCount: 1 });
    expect(segmentsOf(read)).toEqual([
      { label: "Sheet Q1", text: 'Name,,42\n"say ""hi"", ok",TRUE' },
    ]);
  });

  it("reads PowerPoint slides in deck order with their notes", async () => {
    const read = await readDocument(
      "deck.pptx",
      pptxOf([{ text: "Welcome" }, { text: "Plan", notes: "Say it slowly" }]),
    );
    expect(read).toMatchObject({ kind: "read", pageCount: 2 });
    expect(segmentsOf(read)).toEqual([
      { label: "Slide 1", text: "Welcome" },
      { label: "Slide 2", text: "Plan\nNotes:\nSay it slowly" },
    ]);
  });

  it("reads UTF-8 text and refuses binaries, legacy and protected Office files and other archives", async () => {
    const read = await readDocument(
      "notes.md",
      Buffer.from("﻿# Title\nBody é"),
    );
    expect(read).toMatchObject({ kind: "read", mediaType: "text/plain" });
    expect(segmentsOf(read)).toEqual([{ text: "# Title\nBody é" }]);
    expect(await readDocument("blob.bin", Buffer.from([1, 0, 2]))).toEqual({
      kind: "refused",
      reason: "unsupportedDocument",
    });
    expect(await readDocument("old.doc", Buffer.from("anything"))).toEqual({
      kind: "refused",
      reason: "legacyOffice",
    });
    expect(
      await readDocument(
        "locked.docx",
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]),
      ),
    ).toEqual({ kind: "refused", reason: "protectedOffice" });
    expect(await readDocument("photos.zip", zipOf({ "a.txt": "x" }))).toEqual({
      kind: "refused",
      reason: "unsupportedDocument",
    });
    expect(await readDocument("empty.txt", Buffer.from("  \n"))).toEqual({
      kind: "unreadable",
      mediaType: "text/plain",
    });
  });

  it("makes a text file that is not UTF-8 unreadable, and keeps a UTF-8 file with a stray byte", async () => {
    const windows1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x2c, 0x31, 0x0a, 0xcc, 0xe8, 0xf0, 0x2c, 0x32, 0x0a]);
    expect(await readDocument("export.csv", windows1251)).toMatchObject({ kind: "unreadable" });
    const stray = await readDocument("notes.txt", Buffer.concat([Buffer.from("a".repeat(1_000)), Buffer.from([0xff]), Buffer.from("b")]));
    expect(stray).toMatchObject({ kind: "read", mediaType: "text/plain" });
    expect(segmentsOf(stray)).toEqual([{ text: `${"a".repeat(1_000)}\uFFFDb` }]);
  });

  it("decodes only the start of a text file that can hold the characters it keeps", async () => {
    const tail = await readDocument("long.txt", Buffer.concat([Buffer.from("a".repeat(2_000_000)), Buffer.alloc(100_000, 0xff)]));
    expect(tail.kind === "read" && tail.document.cut).toBe(true);
    expect(segmentsOf(tail)[0]?.text).toBe("a".repeat(400_000));
    const mojibake = Buffer.concat([Buffer.alloc(380_000, 0x61), Buffer.alloc(1_300_000, 0x62)]);
    for (let at = 0; at < 380_000; at += 20) {
      mojibake[at] = 0xff;
    }
    expect(await readDocument("export.csv", mojibake)).toMatchObject({ kind: "unreadable" });
    const euros = await readDocument("prices.txt", Buffer.from("€".repeat(600_000)));
    expect(euros.kind === "read" && euros.document.cut).toBe(true);
    expect(segmentsOf(euros)[0]?.text).toBe("€".repeat(400_000));
  });

  it("keeps at most 400,000 characters of a document and says it cut", async () => {
    const read = await readDocument(
      "long.txt",
      Buffer.from("a".repeat(500_000)),
    );
    expect(read.kind === "read" && read.document.cut).toBe(true);
    expect(segmentsOf(read)[0]?.text).toBe("a".repeat(400_000));
  });

  it("refuses a zip bomb, an encrypted entry and a damaged archive, which make the Office file unreadable", async () => {
    const bomb = zipOf({
      "_rels/.rels": "<Relationships/>",
      "word/document.xml": Buffer.alloc(20 * 1024 * 1024, 0x20),
    });
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => openZip(bomb).read("word/document.xml")).toThrow(ZipFailure);
    expect(await readDocument("bomb.docx", bomb)).toEqual({
      kind: "unreadable",
      mediaType: docx,
    });
    expect(() => openZip(zipOf({ "a.xml": "x" }, { flags: 1 }))).toThrow(
      expect.objectContaining({ defect: "encrypted" }),
    );
    expect(() => openZip(Buffer.from("PK\u0003\u0004 damaged"))).toThrow(
      expect.objectContaining({ defect: "malformed" }),
    );
    const stored = openZip(zipOf({ "a.xml": "plain" }, { stored: true }));
    expect(stored.read("a.xml")?.toString()).toBe("plain");
    expect(stored.read("missing.xml")).toBeUndefined();
  });

  it("keeps a sheet's name to one line of 100 characters, counts it in the limit, and keeps at most 1,000 segments", async () => {
    const named = await readDocument(
      "names.xlsx",
      xlsxOf([{ name: `Q1\n${"n".repeat(500_000)}`, xml: '<row r="1"><c r="A1"><v>1</v></c></row>' }], []),
    );
    expect(segmentsOf(named)).toEqual([{ label: `Sheet Q1 ${"n".repeat(91)}`, text: "1" }]);
    const deck = await readDocument(
      "deck.pptx",
      pptxOf(Array.from({ length: 1_200 }, () => ({ text: "s" }))),
    );
    expect(segmentsOf(deck)).toHaveLength(1_000);
    expect(deck.kind === "read" && deck.document.cut).toBe(true);
  });

  it("tidies a long run of spaces in linear time", async () => {
    const started = performance.now();
    const read = await readDocument("pad.txt", Buffer.from(`${" ".repeat(300_000)}x\t y \n`));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(segmentsOf(read)).toEqual([{ text: "x\t y" }]);
  });

  it("cuts a large sheet or Word file at the limit instead of making it unreadable", async () => {
    const row = (index: number) =>
      `<row r="${index}">${Array.from({ length: 30 }, (_, column) => `<c><v>${index * 30 + column}</v></c>`).join("")}</row>`;
    const sheet = Array.from({ length: 10_000 }, (_, index) => row(index + 1)).join("");
    const book = await readDocument("big.xlsx", xlsxOf([{ name: "Data", xml: sheet }, { name: "More", xml: row(1) }], []));
    expect(book).toMatchObject({ kind: "read", pageCount: 2 });
    expect(book.kind === "read" && book.document.cut).toBe(true);
    const paragraphs = Array.from({ length: 30_000 }, (_, index) => `<w:p><w:pPr><w:b/></w:pPr><w:r><w:rPr><w:i/></w:rPr><w:t>Paragraph ${index}</w:t></w:r></w:p>`).join("");
    const memo = await readDocument("long.docx", docxOf(paragraphs));
    expect(memo.kind === "read" && memo.document.cut).toBe(true);
  });

  it("keeps the start of a part past the limits with readStart, and read still refuses it", () => {
    const text = Array.from({ length: 2_000 }, (_, index) => `line ${index}\n`).join("");
    for (const stored of [false, true]) {
      const archive = openZip(zipOf({ "a.xml": text, "b.xml": "b".repeat(1_000) }, { stored }), { partBytes: 1_000, totalBytes: 1_500 });
      const start = archive.readStart("a.xml");
      expect(start?.cut).toBe(true);
      expect(start?.bytes.length).toBeLessThanOrEqual(1_000);
      expect(start?.bytes.length).toBeGreaterThan(900);
      expect(text.startsWith(start?.bytes.toString() ?? "-")).toBe(true);
      const next = archive.readStart("b.xml");
      expect(next?.cut).toBe(true);
      expect((start?.bytes.length ?? 0) + (next?.bytes.length ?? 0)).toBeLessThanOrEqual(1_500);
      expect(() => openZip(zipOf({ "a.xml": text }, { stored }), { partBytes: 1_000, totalBytes: 2_000 }).read("a.xml")).toThrow(
        expect.objectContaining({ defect: "tooLarge" }),
      );
    }
  });

  it("ends a cut sheet at its last whole row and reads no later sheet", () => {
    const rows = Array.from({ length: 200 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${123_456_789 + index}</v></c><c r="B${index + 1}"><v>${index}</v></c></row>`).join("");
    const book = officeText(
      "xlsx",
      openZip(xlsxOf([{ name: "Data", xml: rows }, { name: "More", xml: '<row r="1"><c r="A1"><v>7</v></c></row>' }], []), { partBytes: 3_000, totalBytes: 64 * 1024 * 1024 }),
    );
    expect(book.document.cut).toBe(true);
    expect(book.document.segments.map((segment) => segment.label)).toEqual(["Sheet Data"]);
    const lines = book.document.segments[0]?.text.split("\n") ?? [];
    expect(lines.length).toBeGreaterThan(10);
    expect(lines).toEqual(lines.map((_, index) => `${123_456_789 + index},${index}`));
  });

  it("closes the elements still open at the end of a part that is not cut, and stops a presentation before the notes of a full slide", () => {
    const closed = (cut: boolean) => {
      const names: string[] = [];
      walkXml("<sst><si><t>Second", { close: (name) => names.push(name) }, { cut });
      return names;
    };
    expect(closed(false)).toEqual(["t", "si", "sst"]);
    expect(closed(true)).toEqual([]);
    const deck = officeText(
      "pptx",
      openZip(pptxOf([{ text: "slide", notes: "n".repeat(5_000) }]), { partBytes: 1_000, totalBytes: 64 * 1024 * 1024 }),
      new SegmentCollector(10),
    );
    expect(deck.document).toEqual({ segments: [{ label: "Slide 1", text: "sli" }], cut: true });
  });

  it("reads a spreadsheet whose sheet unpacks past 16 MiB from its start instead of making it unreadable", async () => {
    const padding = "p".repeat(5_000);
    const rows = Array.from({ length: 4_000 }, (_, index) => `<row r="${index + 1}" x="${padding}"><c r="A${index + 1}"><v>${index}</v></c></row>`).join("");
    const read = await readDocument("export.xlsx", xlsxOf([{ name: "Export", xml: rows }], []));
    expect(read).toMatchObject({ kind: "read", pageCount: 1 });
    expect(read.kind === "read" && read.document.cut).toBe(true);
    expect(segmentsOf(read)[0]?.text.startsWith("0\n1\n2\n")).toBe(true);
  }, 30_000);

  it("reads no tab stop as a tab, bounds a sheet's column to Excel's 16,384, and keeps a character whole at the 400,000 cut", async () => {
    const memo = await readDocument(
      "memo.docx",
      docxOf('<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>B</w:t><w:tab/><w:t>C</w:t></w:r></w:p><a:p><a:pPr><a:tabLst><a:tab pos="0"/></a:tabLst></a:pPr><a:r><a:t>D</a:t></a:r></a:p>'),
    );
    expect(segmentsOf(memo)).toEqual([{ text: "A\nB\tC\nD" }]);
    const wide = await readDocument("wide.xlsx", xlsxOf([{ name: "Data", xml: '<row r="1"><c r="AAAAAAAA1"><v>1</v></c><c r="XFE1"><v>2</v></c></row>' }], []));
    expect(segmentsOf(wide)).toEqual([{ label: "Sheet Data", text: "1,2" }]);
    const emoji = await readDocument("emoji.txt", Buffer.from(`${"a".repeat(399_999)}😀`));
    expect(segmentsOf(emoji)[0]?.text).toBe("a".repeat(399_999));
  });

  it("refuses XML nested too deep", async () => {
    const deep = `${"<w:p>".repeat(300)}x${"</w:p>".repeat(300)}`;
    expect(await readDocument("deep.docx", docxOf(deep))).toMatchObject({
      kind: "unreadable",
    });
  });
});
