import { countElement, maxDepth, readUint, toSafeNumber, Unreadable } from "./clipBytes.js";
import type { Budget } from "./clipBytes.js";

const unknownSize = -1;

const ebmlIDs = {
  segment: 0x18538067,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  duration: 0x4489,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  defaultDuration: 0x23e383,
  cluster: 0x1f43b675,
  timecode: 0xe7,
  simpleBlock: 0xa3,
  blockGroup: 0xa0,
  block: 0xa1,
  blockDuration: 0x9b,
  position: 0xa7,
  previousSize: 0xab,
  checksum: 0xbf,
  void: 0xec,
  silentTracks: 0x5854,
  seekHead: 0x114d9b74,
  cues: 0x1c53bb6b,
  tags: 0x1254c367,
  chapters: 0x1043a770,
  attachments: 0x1941a469,
};

const entered = new Set([ebmlIDs.segment, ebmlIDs.info, ebmlIDs.tracks, ebmlIDs.trackEntry]);

const clusterChildren = new Set([ebmlIDs.timecode, ebmlIDs.simpleBlock, ebmlIDs.blockGroup, ebmlIDs.position, ebmlIDs.previousSize, ebmlIDs.checksum, ebmlIDs.void, ebmlIDs.silentTracks]);

const segmentChildren = new Set([ebmlIDs.cluster, ebmlIDs.info, ebmlIDs.tracks, ebmlIDs.seekHead, ebmlIDs.cues, ebmlIDs.tags, ebmlIDs.chapters, ebmlIDs.attachments]);

const longestFrameNanoseconds = 120_000_000;

interface Block {
  startsAt: number;
  frames: number;
  blockDuration: number;
}

interface Timing {
  scale: number;
  declared: number;
  defaultDuration: number;
  trackEntries: number;
  blocks: Block[];
}

interface Element {
  elementID: number;
  body: number;
  end: number;
  unknown: boolean;
}

function readVint(bytes: Uint8Array, offset: number, keepMarker: boolean): { value: number; length: number } {
  const first = bytes[offset];
  if (first === undefined || first === 0) {
    throw new Unreadable("bad variable integer");
  }
  const length = Math.clz32(first) - 23;
  if (offset + length > bytes.length) {
    throw new Unreadable("bad variable integer");
  }
  let value = BigInt(first);
  if (!keepMarker) {
    value = BigInt(first & (0xff >> length));
  }
  let allOnes = value === BigInt((1 << (8 - length)) - 1);
  for (let index = 1; index < length; index += 1) {
    const next = bytes[offset + index] ?? 0;
    allOnes = allOnes && next === 0xff;
    value = (value << 8n) | BigInt(next);
  }
  if (!keepMarker && allOnes) {
    return { value: unknownSize, length };
  }
  return { value: toSafeNumber(value), length };
}

function element(bytes: Uint8Array, offset: number, limit: number): Element {
  const elementID = readVint(bytes, offset, true);
  const size = readVint(bytes, offset + elementID.length, false);
  const body = offset + elementID.length + size.length;
  if (size.value === unknownSize) {
    if (elementID.value !== ebmlIDs.segment && elementID.value !== ebmlIDs.cluster) {
      throw new Unreadable("unknown size");
    }
    return { elementID: elementID.value, body, end: limit, unknown: true };
  }
  if (body + size.value > limit) {
    throw new Unreadable("truncated element");
  }
  return { elementID: elementID.value, body, end: body + size.value, unknown: false };
}

function readFloat(bytes: Uint8Array, found: Element): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset + found.body, found.end - found.body);
  let value = Number.NaN;
  if (view.byteLength === 4) {
    value = view.getFloat32(0);
  } else if (view.byteLength === 8) {
    value = view.getFloat64(0);
  }
  if (!Number.isFinite(value) || value < 0) {
    throw new Unreadable("bad duration");
  }
  return value;
}

function blockOf(bytes: Uint8Array, found: Element, clusterTimecode: number): Block {
  const track = readVint(bytes, found.body, false);
  const at = found.body + track.length;
  if (at + 3 > found.end) {
    throw new Unreadable("short block");
  }
  const relative = new DataView(bytes.buffer, bytes.byteOffset + at, 2).getInt16(0);
  let frames = 1;
  if (((bytes[at + 2] ?? 0) & 0x06) !== 0) {
    if (at + 4 > found.end) {
      throw new Unreadable("short laced block");
    }
    frames = (bytes[at + 3] ?? 0) + 1;
  }
  return { startsAt: clusterTimecode + relative, frames, blockDuration: 0 };
}

function blockGroupOf(bytes: Uint8Array, found: Element, clusterTimecode: number, budget: Budget): Block {
  let block: Block | undefined;
  let blockDuration = 0;
  for (let offset = found.body; offset < found.end; ) {
    countElement(budget);
    const child = element(bytes, offset, found.end);
    if (child.unknown) {
      throw new Unreadable("bad block group");
    }
    if (child.elementID === ebmlIDs.block) {
      block = blockOf(bytes, child, clusterTimecode);
    } else if (child.elementID === ebmlIDs.blockDuration) {
      blockDuration = readUint(bytes, child.body, child.end);
    }
    offset = child.end;
  }
  if (!block) {
    throw new Unreadable("block group without block");
  }
  return { ...block, blockDuration };
}

function walkCluster(bytes: Uint8Array, start: number, limit: number, timing: Timing, budget: Budget): number {
  const timecodes: number[] = [];
  const blocks: Block[] = [];
  let offset = start;
  while (offset < limit) {
    countElement(budget);
    const found = element(bytes, offset, limit);
    if (segmentChildren.has(found.elementID)) {
      break;
    }
    if (!clusterChildren.has(found.elementID) || found.unknown) {
      throw new Unreadable("unknown cluster child");
    }
    if (found.elementID === ebmlIDs.timecode) {
      timecodes.push(readUint(bytes, found.body, found.end));
    } else if (found.elementID === ebmlIDs.simpleBlock) {
      blocks.push(blockOf(bytes, found, 0));
    } else if (found.elementID === ebmlIDs.blockGroup) {
      blocks.push(blockGroupOf(bytes, found, 0, budget));
    }
    offset = found.end;
  }
  const [timecode] = timecodes;
  if (timecode === undefined || timecodes.length > 1) {
    throw new Unreadable("a cluster needs exactly one timestamp");
  }
  for (const block of blocks) {
    timing.blocks.push({ ...block, startsAt: block.startsAt + timecode });
  }
  return offset;
}

/*
 * Walks EBML elements, entering the Segment, Info, Tracks and TrackEntry
 * masters and every Cluster. MediaRecorder writes the Segment and its
 * Clusters without sizes, so a Cluster of unknown size ends at the first
 * element that cannot belong to it.
 */
function walk(bytes: Uint8Array, start: number, limit: number, depth: number, parent: number, timing: Timing, budget: Budget): void {
  if (depth > maxDepth) {
    throw new Unreadable("too deep");
  }
  let offset = start;
  while (offset < limit) {
    countElement(budget);
    const found = element(bytes, offset, limit);
    let next = found.end;
    if (found.elementID === ebmlIDs.cluster) {
      next = walkCluster(bytes, found.body, found.end, timing, budget);
      if (!found.unknown && next !== found.end) {
        throw new Unreadable("bad cluster");
      }
    } else if (entered.has(found.elementID)) {
      if (found.elementID === ebmlIDs.trackEntry) {
        timing.trackEntries += 1;
      }
      walk(bytes, found.body, found.end, depth + 1, found.elementID, timing, budget);
    } else if (found.elementID === ebmlIDs.timecodeScale && parent === ebmlIDs.info) {
      timing.scale = readUint(bytes, found.body, found.end);
    } else if (found.elementID === ebmlIDs.duration && parent === ebmlIDs.info) {
      timing.declared = readFloat(bytes, found);
    } else if (found.elementID === ebmlIDs.defaultDuration && parent === ebmlIDs.trackEntry) {
      timing.defaultDuration = Math.max(timing.defaultDuration, readUint(bytes, found.body, found.end));
    }
    offset = next;
  }
}

/*
 * The duration of a WebM clip from its timestamps, without decoding audio:
 * the later of the declared Duration and the end of its last block (start,
 * plus its BlockDuration or its laced frames at the track's
 * DefaultDuration, or, when nothing gives it, its frames at 120 ms, the
 * longest Opus frame), in seconds, for a clip of one track, as MediaRecorder
 * writes audio. A Cluster of unknown size ends at the
 * next Segment-level element; any other child it does not know makes the
 * clip unreadable.
 */
export function webmSeconds(bytes: Uint8Array): number {
  const timing: Timing = { scale: 1_000_000, declared: 0, defaultDuration: 0, trackEntries: 0, blocks: [] };
  walk(bytes, 0, bytes.length, 0, 0, timing, { elements: 0 });
  if (timing.scale <= 0 || timing.blocks.length === 0 || timing.trackEntries > 1) {
    throw new Unreadable("no timing, or more than one track");
  }
  let last = 0;
  for (const block of timing.blocks) {
    let lasts = Math.max(block.blockDuration * timing.scale, block.frames * timing.defaultDuration);
    if (lasts === 0) {
      lasts = block.frames * longestFrameNanoseconds;
    }
    last = Math.max(last, block.startsAt * timing.scale + lasts);
  }
  return Math.max(last, timing.declared * timing.scale) / 1e9;
}
