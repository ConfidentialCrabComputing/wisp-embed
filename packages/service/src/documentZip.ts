import { constants, inflateRawSync } from "node:zlib";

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

export interface ZipPart {
  bytes: Buffer;
  cut: boolean;
}

export interface ZipArchive {
  names: string[];
  read: (name: string) => Buffer | undefined;
  readStart: (name: string) => ZipPart | undefined;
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

function inflatedWithin(
  data: Buffer,
  limit: number,
  finishFlush: number,
): Buffer | undefined {
  try {
    const part = inflateRawSync(data, {
      finishFlush,
      maxOutputLength: limit + 1,
    });
    if (part.length <= limit) {
      return part;
    }
    return undefined;
  } catch (error) {
    if (error instanceof RangeError) {
      return undefined;
    }
    return fail("malformed");
  }
}

/*
 * The start of a deflated part that unpacks past limit: the output of the
 * longest compressed prefix that unpacks to at most limit bytes. Inflation
 * cannot stop at an output size and keep what it unpacked, so this searches
 * the prefix by halves, each unpacked with a sync flush that reads a cut
 * stream as far as it goes.
 */
function inflatedStart(data: Buffer, limit: number): Buffer {
  let kept: Buffer = Buffer.alloc(0);
  let low = 0;
  let high = data.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const part = inflatedWithin(
      data.subarray(0, middle),
      limit,
      constants.Z_SYNC_FLUSH,
    );
    if (part) {
      kept = part;
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return kept;
}

function inflated(data: Buffer, limit: number, cuttable: boolean): ZipPart {
  const whole = inflatedWithin(data, limit, constants.Z_FINISH);
  if (whole) {
    return { bytes: whole, cut: false };
  }
  if (!cuttable) {
    return fail("tooLarge");
  }
  return { bytes: inflatedStart(data, limit), cut: true };
}

/*
 * A ZIP archive read from memory with no trust in its headers: no ZIP64, no
 * encrypted entry, only stored and deflated parts. Each part may unpack to at
 * most limits.partBytes and the archive's parts together to at most
 * limits.totalBytes, counted on the bytes really unpacked, so a declared size
 * cannot hide a zip bomb. read refuses a part past these limits; readStart
 * keeps its start within them and says that it cut. A missing part reads as
 * undefined.
 */
export function openZip(
  bytes: Buffer,
  limits: ZipLimits = defaultZipLimits,
): ZipArchive {
  const entries = centralEntries(bytes);
  let unpacked = 0;
  const unpack = (name: string, cuttable: boolean): ZipPart | undefined => {
    const entry = entries.get(name);
    if (!entry) {
      return undefined;
    }
    const data = compressedData(bytes, entry);
    const remaining = Math.min(limits.partBytes, limits.totalBytes - unpacked);
    let part: ZipPart;
    if (entry.method === stored) {
      part = { bytes: data.subarray(0, remaining), cut: data.length > remaining };
    } else if (entry.method === deflated) {
      part = inflated(data, remaining, cuttable);
    } else {
      return fail("malformed");
    }
    if (part.cut && !cuttable) {
      fail("tooLarge");
    }
    unpacked += part.bytes.length;
    return part;
  };
  return {
    names: [...entries.keys()],
    read: (name) => unpack(name, false)?.bytes,
    readStart: (name) => unpack(name, true),
  };
}
