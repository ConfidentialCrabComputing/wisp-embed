export const documentMediaTypes = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
] as const;

export type DocumentMediaType = (typeof documentMediaTypes)[number];

export type OfficeKind = "docx" | "xlsx" | "pptx";

export type DocumentRefusal =
  "unsupportedDocument" | "legacyOffice" | "protectedOffice";

export type DocumentKind =
  { kind: "pdf" } | { kind: "office"; office: OfficeKind } | { kind: "text" };

export const officeMediaTypes: Record<OfficeKind, DocumentMediaType> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const textScanBytes = 8192;

const pdfMagic = [0x25, 0x50, 0x44, 0x46, 0x2d];
const zipMagic = [0x50, 0x4b, 0x03, 0x04];
const compoundMagic = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const officeExtensions: readonly string[] = ["docx", "xlsx", "pptx"];
const legacyExtensions: readonly string[] = ["doc", "xls", "ppt"];

function startsWith(bytes: Uint8Array, magic: number[]): boolean {
  return magic.every((byte, index) => bytes[index] === byte);
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0) {
    return "";
  }
  return name.slice(dot + 1).toLowerCase();
}

export function mediaTypeOf(kind: DocumentKind): DocumentMediaType {
  if (kind.kind === "pdf") {
    return "application/pdf";
  }
  if (kind.kind === "office") {
    return officeMediaTypes[kind.office];
  }
  return "text/plain";
}

/*
 * The kind of a document from its first bytes and its name, never from a
 * declared media type. A PDF starts with "%PDF-". A Word, Excel or PowerPoint
 * file is a ZIP archive with the matching extension; with a compound-file
 * header it is either a legacy .doc/.xls/.ppt or an encrypted OOXML file, both
 * refused with what to do. A file with no NUL byte in its first 8 KB reads as
 * UTF-8 text. Anything else is not supported.
 */
export function documentKindOf(
  name: string,
  head: Uint8Array,
): DocumentKind | DocumentRefusal {
  const extension = extensionOf(name);
  if (startsWith(head, pdfMagic)) {
    return { kind: "pdf" };
  }
  if (legacyExtensions.includes(extension)) {
    return "legacyOffice";
  }
  if (startsWith(head, compoundMagic)) {
    if (officeExtensions.includes(extension)) {
      return "protectedOffice";
    }
    return "unsupportedDocument";
  }
  if (startsWith(head, zipMagic)) {
    if (officeExtensions.includes(extension)) {
      return { kind: "office", office: extension as OfficeKind };
    }
    return "unsupportedDocument";
  }
  if (head.subarray(0, textScanBytes).includes(0)) {
    return "unsupportedDocument";
  }
  return { kind: "text" };
}
