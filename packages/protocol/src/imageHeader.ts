export const imageMediaTypes = ["image/jpeg", "image/png", "image/webp"] as const;

export type ImageMediaType = (typeof imageMediaTypes)[number];

export type ImageDefect = "notAnImage" | "truncated" | "malformed";

export interface ImageHeader {
  mediaType: ImageMediaType;
  width: number;
  height: number;
}

interface Dimensions {
  width: number;
  height: number;
}

type Parsed = Dimensions | ImageDefect;

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngChunkOverhead = 12;
const pngHeaderLength = 13;
const jpegStart = [0xff, 0xd8, 0xff];
const jpegMarker = 0xff;
const jpegStartOfScan = 0xda;
const jpegEndOfImage = 0xd9;
const jpegFrameMarkers: ReadonlySet<number> = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
const jpegFrameHeaderLength = 10;
const jpegFrameFixedLength = 8;
const jpegComponentLength = 3;
const jpegScanFixedLength = 6;
const jpegScanComponentLength = 2;
const riffHeaderLength = 8;
const webpMinLength = 30;
const webpDimensionMask = 0x3fff;
const webpLosslessDimensionBits = 14;
const webpChunkHeaderLength = 8;
const webpFirstChunk = 12;

function ascii(text: string): number[] {
  return Array.from(text, (character) => character.charCodeAt(0));
}

function has(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  return offset + expected.length <= bytes.length && expected.every((byte, index) => bytes[offset + index] === byte);
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function dimensions(width: number, height: number): Parsed {
  if (width > 0 && height > 0) {
    return { width, height };
  }
  return "malformed";
}

function typeAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/*
 * A PNG is its signature, then chunks laid end to end: the first is IHDR,
 * at least one is IDAT, and the last is an empty IEND whose end is the end
 * of the file.
 */
function parsePNG(bytes: Uint8Array): Parsed {
  const view = viewOf(bytes);
  let offset = pngSignature.length;
  let hasData = false;
  while (offset + pngChunkOverhead <= bytes.length) {
    const length = view.getUint32(offset);
    const type = typeAt(bytes, offset + 4);
    const end = offset + pngChunkOverhead + length;
    if (offset === pngSignature.length && (type !== "IHDR" || length !== pngHeaderLength)) {
      return "malformed";
    }
    if (end > bytes.length) {
      return "truncated";
    }
    if (type === "IEND" && (end !== bytes.length || length !== 0 || !hasData)) {
      return "malformed";
    }
    if (type === "IEND") {
      return dimensions(view.getUint32(16), view.getUint32(20));
    }
    hasData ||= type === "IDAT";
    offset = end;
  }
  return "truncated";
}

function isStandaloneJPEGMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

function jpegScanEnd(bytes: Uint8Array, view: DataView, offset: number): number | ImageDefect {
  const length = view.getUint16(offset + 2);
  const end = offset + 2 + length;
  if (end > bytes.length) {
    return "truncated";
  }
  if (length < jpegScanFixedLength + jpegScanComponentLength) {
    return "malformed";
  }
  const components = view.getUint8(offset + 4);
  if (components === 0 || length !== jpegScanFixedLength + jpegScanComponentLength * components) {
    return "malformed";
  }
  return end;
}

function jpegFrameSize(bytes: Uint8Array, view: DataView, offset: number): Parsed {
  if (offset + jpegFrameHeaderLength > bytes.length) {
    return "truncated";
  }
  const components = view.getUint8(offset + 9);
  if (components === 0 || view.getUint16(offset + 2) !== jpegFrameFixedLength + jpegComponentLength * components) {
    return "malformed";
  }
  return dimensions(view.getUint16(offset + 7), view.getUint16(offset + 5));
}

/*
 * Walks the JPEG markers up to the first scan, which must follow a frame
 * header; both headers must have exactly the length their component counts
 * give. The frame gives the size, and the answer says where the scan's
 * header ends.
 */
function jpegHeader(bytes: Uint8Array): (Dimensions & { scan: number }) | ImageDefect {
  const view = viewOf(bytes);
  let offset = 2;
  let size: Dimensions | undefined;
  for (;;) {
    if (offset + 4 > bytes.length) {
      return "truncated";
    }
    if (bytes[offset] !== jpegMarker) {
      return "malformed";
    }
    const marker = view.getUint8(offset + 1);
    const length = view.getUint16(offset + 2);
    if (marker === jpegMarker) {
      offset += 1;
    } else if (isStandaloneJPEGMarker(marker)) {
      offset += 2;
    } else if (marker === jpegStartOfScan && size) {
      const scan = jpegScanEnd(bytes, view, offset);
      if (typeof scan === "string") {
        return scan;
      }
      return { ...size, scan };
    } else if (marker === jpegStartOfScan || marker === jpegEndOfImage || length < 2) {
      return "malformed";
    } else if (jpegFrameMarkers.has(marker)) {
      const frame = jpegFrameSize(bytes, view, offset);
      if (typeof frame === "string") {
        return frame;
      }
      size ??= frame;
      offset += 2 + length;
    } else {
      offset += 2 + length;
    }
  }
}

function lastEndOfImage(bytes: Uint8Array): number {
  for (let index = bytes.length - 2; index >= 0; index -= 1) {
    if (bytes[index] === jpegMarker && bytes[index + 1] === jpegEndOfImage) {
      return index;
    }
  }
  return -1;
}

function parseJPEG(bytes: Uint8Array): Parsed {
  const header = jpegHeader(bytes);
  if (typeof header === "string") {
    return header;
  }
  if (lastEndOfImage(bytes) < header.scan) {
    return "truncated";
  }
  return { width: header.width, height: header.height };
}

function chunkEnd(view: DataView, offset: number): number {
  const length = view.getUint32(offset + 4, true);
  return offset + webpChunkHeaderLength + length + (length % 2);
}

function isPadded(bytes: Uint8Array, view: DataView, offset: number): boolean {
  const end = chunkEnd(view, offset);
  return end <= bytes.length && (view.getUint32(offset + 4, true) % 2 === 0 || bytes[end - 1] === 0);
}

function hasImageChunk(bytes: Uint8Array, view: DataView, from: number): boolean {
  let offset = from;
  while (offset + webpChunkHeaderLength <= bytes.length && isPadded(bytes, view, offset)) {
    if (["VP8 ", "VP8L", "ANMF"].includes(typeAt(bytes, offset)) && view.getUint32(offset + 4, true) > 0) {
      return true;
    }
    offset = chunkEnd(view, offset);
  }
  return false;
}

function uint24(view: DataView, offset: number): number {
  return view.getUint16(offset, true) | (view.getUint8(offset + 2) << 16);
}

const webpChunks: Readonly<Record<string, { minLength: number; parse: (bytes: Uint8Array, view: DataView) => Parsed }>> = {
  "VP8 ": {
    minLength: 10,
    parse: (bytes, view) => {
      if (!has(bytes, 23, [0x9d, 0x01, 0x2a])) {
        return "malformed";
      }
      return dimensions(view.getUint16(26, true) & webpDimensionMask, view.getUint16(28, true) & webpDimensionMask);
    },
  },
  VP8L: {
    minLength: 5,
    parse: (bytes, view) => {
      if (bytes[20] !== 0x2f) {
        return "malformed";
      }
      const bits = view.getUint32(21, true);
      return dimensions((bits & webpDimensionMask) + 1, ((bits >>> webpLosslessDimensionBits) & webpDimensionMask) + 1);
    },
  },
  VP8X: {
    minLength: 10,
    parse: (bytes, view) => {
      if (!hasImageChunk(bytes, view, chunkEnd(view, webpFirstChunk))) {
        return "malformed";
      }
      return dimensions(uint24(view, 24) + 1, uint24(view, 27) + 1);
    },
  },
};

function parseWEBP(bytes: Uint8Array): Parsed {
  if (bytes.length < webpMinLength) {
    return "truncated";
  }
  const view = viewOf(bytes);
  const declared = view.getUint32(4, true) + riffHeaderLength;
  if (bytes.length < declared) {
    return "truncated";
  }
  const chunk = webpChunks[typeAt(bytes, 12)];
  const chunkLength = view.getUint32(16, true);
  const firstEnd = chunkEnd(view, webpFirstChunk);
  if (bytes.length > declared || chunk === undefined || chunkLength < chunk.minLength || firstEnd > declared || (chunkLength % 2 === 1 && bytes[firstEnd - 1] !== 0)) {
    return "malformed";
  }
  return chunk.parse(bytes, view);
}

const formats: { mediaType: ImageMediaType; matches: (bytes: Uint8Array) => boolean; parse: (bytes: Uint8Array) => Parsed }[] = [
  { mediaType: "image/png", matches: (bytes) => has(bytes, 0, pngSignature), parse: parsePNG },
  { mediaType: "image/jpeg", matches: (bytes) => has(bytes, 0, jpegStart), parse: parseJPEG },
  { mediaType: "image/webp", matches: (bytes) => has(bytes, 0, ascii("RIFF")) && has(bytes, 8, ascii("WEBP")), parse: parseWEBP },
];

/*
 * The kind and pixel size of a complete JPEG, PNG or WEBP file, judged from
 * its container alone, or why it is not one. Vendored from the Runtime's
 * image header reader, without GIF, and stricter about completeness.
 */
export function readImageHeader(bytes: Uint8Array): ImageHeader | ImageDefect {
  const format = formats.find((candidate) => candidate.matches(bytes));
  if (!format) {
    return "notAnImage";
  }
  const parsed = format.parse(bytes);
  if (typeof parsed === "string") {
    return parsed;
  }
  return { mediaType: format.mediaType, ...parsed };
}
