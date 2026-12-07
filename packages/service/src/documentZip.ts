import { inflateRawSync } from "node:zlib";

export type ZipDefect = "malformed" | "encrypted" | "zip64" | "tooLarge";

export class ZipFailure extends Error {
  constructor(readonly defect: ZipDefect) {
    super(defect);
    this.name = "ZipFailure";
  }
}

export interface ZipLimits {
  partBytes: number;
  totalBytes: number;
}

export interface ZipArchive {
  names: string[];
  read: (name: string) => Buffer | undefined;
}

interface ZipEntry {
  method: number;
  compressedSize: number;
  localOffset: number;
}

export const defaultZipLimits: ZipLimits = {
  partBytes: 16 * 1024 * 1024,
  totalBytes: 64 * 1024 * 1024,
};

const endSignature = 0x06054b50;
const centralSignature = 0x02014b50;
const localSignature = 0x04034b50;
const endRecordBytes = 22;
const maxCommentBytes = 0xffff;
const maxEntries = 10_000;
const stored = 0;
const deflated = 8;

function fail(defect: ZipDefect): never {
  throw new ZipFailure(defect);
}

function endRecordOffset(bytes: Buffer): number {
  const lowest = Math.max(0, bytes.length - endRecordBytes - maxCommentBytes);
  for (
    let offset = bytes.length - endRecordBytes;
    offset >= lowest;
    offset -= 1
  ) {
    if (bytes.readUInt32LE(offset) === endSignature) {
      return offset;
    }
  }
  return fail("malformed");
}

function centralEntries(bytes: Buffer): Map<string, ZipEntry> {
  if (bytes.length < endRecordBytes) {
    fail("malformed");
  }
  const end = endRecordOffset(bytes);
  const count = bytes.readUInt16LE(end + 10);
  const directoryOffset = bytes.readUInt32LE(end + 16);
  if (count === 0xffff || directoryOffset === 0xffffffff) {
    fail("zip64");
  }
  if (count > maxEntries) {
    fail("malformed");
  }
  const entries = new Map<string, ZipEntry>();
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (
      offset + 46 > bytes.length ||
      bytes.readUInt32LE(offset) !== centralSignature
    ) {
      fail("malformed");
    }
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    if ((flags & 1) === 1) {
      fail("encrypted");
    }
    if (compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      fail("zip64");
    }
    const nameEnd = offset + 46 + nameLength;
    if (nameEnd > bytes.length) {
      fail("malformed");
    }
    entries.set(bytes.subarray(offset + 46, nameEnd).toString("utf8"), {
      method,
      compressedSize,
      localOffset,
    });
    offset = nameEnd + extraLength + commentLength;
  }
  return entries;
}

function compressedData(bytes: Buffer, entry: ZipEntry): Buffer {
  const header = entry.localOffset;
  if (
    header + 30 > bytes.length ||
    bytes.readUInt32LE(header) !== localSignature
  ) {
    fail("malformed");
  }
  const start =
    header +
    30 +
    bytes.readUInt16LE(header + 26) +
    bytes.readUInt16LE(header + 28);
  const end = start + entry.compressedSize;
  if (end > bytes.length) {
    fail("malformed");
  }
  return bytes.subarray(start, end);
}

function inflated(data: Buffer, limit: number): Buffer {
  try {
    return inflateRawSync(data, { maxOutputLength: limit + 1 });
  } catch (error) {
    if (error instanceof RangeError) {
      return fail("tooLarge");
    }
    return fail("malformed");
  }
}

/*
 * A ZIP archive read from memory with no trust in its headers: no ZIP64, no
 * encrypted entry, only stored and deflated parts. Each part may unpack to at
 * most limits.partBytes and the archive's parts together to at most
 * limits.totalBytes, counted on the bytes really unpacked, so a declared size
 * cannot hide a zip bomb. A missing part reads as undefined.
 */
export function openZip(
  bytes: Buffer,
  limits: ZipLimits = defaultZipLimits,
): ZipArchive {
  const entries = centralEntries(bytes);
  let unpacked = 0;
  const read = (name: string): Buffer | undefined => {
    const entry = entries.get(name);
    if (!entry) {
      return undefined;
    }
    const data = compressedData(bytes, entry);
    const remaining = Math.min(limits.partBytes, limits.totalBytes - unpacked);
    let part: Buffer;
    if (entry.method === stored) {
      part = data;
    } else if (entry.method === deflated) {
      part = inflated(data, remaining);
    } else {
      return fail("malformed");
    }
    if (part.length > remaining) {
      fail("tooLarge");
    }
    unpacked += part.length;
    return part;
  };
  return { names: [...entries.keys()], read };
}
