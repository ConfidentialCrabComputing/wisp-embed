import { fileURLToPath } from "node:url";
import { SegmentCollector } from "./documentText.js";
import type { DocumentText } from "./documentText.js";

export interface PdfText {
  document: DocumentText;
  pageCount: number;
}

export class PdfUnreadable extends Error {
  constructor(readonly reason: "noText" | "password") {
    super(reason);
    this.name = "PdfUnreadable";
  }
}

const maxPages = 1000;
const workerModule = "pdfjs-dist/legacy/build/pdf.worker.mjs";
const cMapDirectory = fileURLToPath(new URL("cmaps/", import.meta.resolve("pdfjs-dist/package.json")));

class DOMMatrixStub {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
}

function Path2DStub(): void {}

function hasLettersOrDigits(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/*
 * Loads pdf.js's legacy build with its worker run on this thread, after the
 * two browser classes it reaches for at load time when no canvas package is
 * installed. pdf.js runs here, in the document child process, never in the
 * service process.
 */
async function loadPdfJs(): Promise<
  typeof import("pdfjs-dist/legacy/build/pdf.mjs")
> {
  const scope = globalThis as unknown as Record<string, unknown>;
  scope.DOMMatrix ??= DOMMatrixStub;
  scope.Path2D ??= Path2DStub;
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker = (await import(workerModule)) as { WorkerMessageHandler: unknown };
  scope.pdfjsWorker = { WorkerMessageHandler: worker.WorkerMessageHandler };
  return pdfjs;
}

/*
 * The text of a PDF, one segment per page, up to 1,000 pages and the
 * collector's characters. A PDF with no letter or digit in any read page
 * is a scan or an image-only file, and a password-protected PDF is refused:
 * both are unreadable.
 */
export async function pdfText(
  bytes: Uint8Array,
  budget = new SegmentCollector(),
): Promise<PdfText> {
  const { getDocument } = await loadPdfJs();
  const task = getDocument({
    data: new Uint8Array(bytes),
    verbosity: 0,
    disableFontFace: true,
    useSystemFonts: false,
    cMapUrl: cMapDirectory,
    cMapPacked: true,
  });
  let pdf: Awaited<typeof task.promise>;
  try {
    pdf = await task.promise;
  } catch (error) {
    if (error instanceof Error && error.name === "PasswordException") {
      throw new PdfUnreadable("password");
    }
    throw error;
  }
  let readable = false;
  const pageCount = pdf.numPages;
  for (
    let number = 1;
    number <= Math.min(pageCount, maxPages) && !budget.full;
    number += 1
  ) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => {
        if (!("str" in item)) {
          return "";
        }
        return `${item.str}${(item.hasEOL && "\n") || ""}`;
      })
      .join("");
    readable ||= hasLettersOrDigits(text);
    budget.start(`Page ${number}`);
    budget.add(text);
    page.cleanup();
  }
  await task.destroy();
  if (!readable) {
    throw new PdfUnreadable("noText");
  }
  const document = budget.result();
  return { document: { ...document, cut: document.cut || pageCount > maxPages }, pageCount };
}
