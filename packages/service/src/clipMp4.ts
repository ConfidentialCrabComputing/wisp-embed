import { countElement, maxDepth, readUint, Unreadable } from "./clipBytes.js";
import type { Budget } from "./clipBytes.js";

const containers = new Set(["moov", "trak", "mdia", "minf", "stbl", "mvex", "moof", "traf", "edts"]);

interface Track {
  timescale: number;
  declared: number;
  defaultSampleDuration: number;
  fragmentEnd: number;
  sampleTable: boolean;
}

interface Timing {
  movieTimescale: number;
  movieDuration: number;
  tracks: Map<number, Track>;
  currentTrack: number;
  fragment: { trackID: number; base: number; defaultSampleDuration: number | undefined; timed: boolean; ran: boolean };
  ends: { trackID: number; end: number }[];
}

interface Box {
  type: string;
  body: number;
  end: number;
}

function box(bytes: Uint8Array, offset: number, limit: number): Box {
  if (offset + 8 > limit) {
    throw new Unreadable("truncated box");
  }
  let size = readUint(bytes, offset, offset + 4);
  const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
  let body = offset + 8;
  if (size === 1) {
    size = readUint(bytes, offset + 8, offset + 16);
    body = offset + 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < body - offset || offset + size > limit) {
    throw new Unreadable("truncated box");
  }
  return { type, body, end: offset + size };
}

function track(timing: Timing, trackID: number): Track {
  const found = timing.tracks.get(trackID);
  if (found) {
    return found;
  }
  const created = { timescale: 0, declared: 0, defaultSampleDuration: 0, fragmentEnd: 0, sampleTable: false };
  timing.tracks.set(trackID, created);
  return created;
}

function fullBox(bytes: Uint8Array, found: Box): { version: number; flags: number; at: number } {
  if (found.body + 4 > found.end) {
    throw new Unreadable("short box");
  }
  return { version: bytes[found.body] ?? 0, flags: readUint(bytes, found.body + 1, found.body + 4), at: found.body + 4 };
}

function fieldWidth(version: number): number {
  if (version === 1) {
    return 8;
  }
  return 4;
}

function timescaleAndDuration(bytes: Uint8Array, found: Box): { timescale: number; duration: number } {
  const { version, at } = fullBox(bytes, found);
  const width = fieldWidth(version);
  const timescaleAt = at + 2 * width;
  if (timescaleAt + 4 + width > found.end) {
    throw new Unreadable("short header box");
  }
  return { timescale: readUint(bytes, timescaleAt, timescaleAt + 4), duration: readUint(bytes, timescaleAt + 4, timescaleAt + 4 + width) };
}

function trackHeader(bytes: Uint8Array, found: Box, timing: Timing): void {
  const { version, at } = fullBox(bytes, found);
  const width = fieldWidth(version);
  const idAt = at + 2 * width;
  if (idAt + 4 > found.end) {
    throw new Unreadable("short track header");
  }
  timing.currentTrack = readUint(bytes, idAt, idAt + 4);
  track(timing, timing.currentTrack);
}

function sampleTable(bytes: Uint8Array, found: Box, timing: Timing): void {
  const { at } = fullBox(bytes, found);
  const count = readUint(bytes, at, at + 4);
  if (at + 4 + count * 8 > found.end) {
    throw new Unreadable("short sample table");
  }
  let total = 0;
  for (let index = 0; index < count; index += 1) {
    const entry = at + 4 + index * 8;
    const samples = readUint(bytes, entry, entry + 4);
    const delta = readUint(bytes, entry + 4, entry + 8);
    if (samples > 0 && delta <= 0) {
      throw new Unreadable("samples without a duration");
    }
    total += samples * delta;
  }
  const owner = track(timing, timing.currentTrack);
  if (!Number.isSafeInteger(total) || owner.sampleTable) {
    throw new Unreadable("sample table out of range or given twice");
  }
  owner.sampleTable = true;
  owner.fragmentEnd = total;
  timing.ends.push({ trackID: timing.currentTrack, end: total });
}

function fragmentHeader(bytes: Uint8Array, found: Box, timing: Timing): void {
  const { flags, at } = fullBox(bytes, found);
  let cursor = at + 4;
  const trackID = readUint(bytes, at, cursor);
  for (const [flag, width] of [[0x01, 8], [0x02, 4]] as const) {
    if ((flags & flag) !== 0) {
      cursor += width;
    }
  }
  let defaultSampleDuration: number | undefined;
  if ((flags & 0x08) !== 0) {
    defaultSampleDuration = readUint(bytes, cursor, cursor + 4);
  }
  timing.fragment = { trackID, base: track(timing, trackID).fragmentEnd, defaultSampleDuration, timed: false, ran: false };
}

function trackRun(bytes: Uint8Array, found: Box, timing: Timing): void {
  const { flags, at } = fullBox(bytes, found);
  const count = readUint(bytes, at, at + 4);
  let cursor = at + 4;
  for (const flag of [0x01, 0x04]) {
    if ((flags & flag) !== 0) {
      cursor += 4;
    }
  }
  const fields = [0x100, 0x200, 0x400, 0x800].filter((flag) => (flags & flag) !== 0).length;
  if (cursor + count * fields * 4 > found.end) {
    throw new Unreadable("short track run");
  }
  const fallback = timing.fragment.defaultSampleDuration ?? track(timing, timing.fragment.trackID).defaultSampleDuration;
  let total = count * fallback;
  if ((flags & 0x100) === 0 && count > 0 && fallback <= 0) {
    throw new Unreadable("samples without a duration");
  }
  if ((flags & 0x100) !== 0) {
    total = 0;
    for (let index = 0; index < count; index += 1) {
      const duration = readUint(bytes, cursor + index * fields * 4, cursor + index * fields * 4 + 4);
      if (duration <= 0) {
        throw new Unreadable("sample without a duration");
      }
      total += duration;
    }
  }
  if (!Number.isSafeInteger(total)) {
    throw new Unreadable("track run out of range");
  }
  timing.fragment.ran = true;
  timing.fragment.base += total;
  track(timing, timing.fragment.trackID).fragmentEnd = timing.fragment.base;
  timing.ends.push({ trackID: timing.fragment.trackID, end: timing.fragment.base });
}

function leaf(bytes: Uint8Array, found: Box, timing: Timing): void {
  if (found.type === "mvhd") {
    const header = timescaleAndDuration(bytes, found);
    timing.movieTimescale = header.timescale;
    timing.movieDuration = header.duration;
  } else if (found.type === "tkhd") {
    trackHeader(bytes, found, timing);
  } else if (found.type === "mdhd") {
    const header = timescaleAndDuration(bytes, found);
    Object.assign(track(timing, timing.currentTrack), { timescale: header.timescale, declared: header.duration });
  } else if (found.type === "stts") {
    sampleTable(bytes, found, timing);
  } else if (found.type === "trex") {
    const { at } = fullBox(bytes, found);
    track(timing, readUint(bytes, at, at + 4)).defaultSampleDuration = readUint(bytes, at + 8, at + 12);
  } else if (found.type === "tfhd") {
    fragmentHeader(bytes, found, timing);
  } else if (found.type === "tfdt") {
    const { version, at } = fullBox(bytes, found);
    const width = fieldWidth(version);
    if (timing.fragment.timed || timing.fragment.ran) {
      throw new Unreadable("a decode time after a run or twice");
    }
    timing.fragment.timed = true;
    timing.fragment.base = readUint(bytes, at, at + width);
  } else if (found.type === "trun") {
    trackRun(bytes, found, timing);
  }
}

function walk(bytes: Uint8Array, start: number, limit: number, depth: number, timing: Timing, budget: Budget): void {
  if (depth > maxDepth) {
    throw new Unreadable("too deep");
  }
  for (let offset = start; offset < limit; ) {
    countElement(budget);
    const found = box(bytes, offset, limit);
    if (containers.has(found.type)) {
      walk(bytes, found.body, found.end, depth + 1, timing, budget);
    } else {
      leaf(bytes, found, timing);
    }
    offset = found.end;
  }
}

/*
 * The duration of an MP4 clip from its boxes, without decoding audio: the
 * longest of the movie header, each track's media header and sample table,
 * and the end of its last fragment (decode time plus run durations, with
 * the fragment's or the track's default duration, a sample without a
 * positive one making the clip unreadable), in seconds. A fragment
 * without a decode time starts where its track's samples so far end: its
 * sample table, then each fragment in turn. A
 * track without a timescale makes the clip unreadable.
 */
export function mp4Seconds(bytes: Uint8Array): number {
  const timing: Timing = { movieTimescale: 0, movieDuration: 0, tracks: new Map(), currentTrack: 0, fragment: { trackID: 0, base: 0, defaultSampleDuration: undefined, timed: false, ran: false }, ends: [] };
  walk(bytes, 0, bytes.length, 0, timing, { elements: 0 });
  if (timing.movieTimescale <= 0 || timing.tracks.size === 0) {
    throw new Unreadable("no timing");
  }
  let longest = timing.movieDuration / timing.movieTimescale;
  for (const [trackID, found] of timing.tracks) {
    if (found.timescale <= 0) {
      throw new Unreadable(`track ${trackID} has no timescale`);
    }
    longest = Math.max(longest, found.declared / found.timescale);
  }
  for (const end of timing.ends) {
    longest = Math.max(longest, end.end / track(timing, end.trackID).timescale);
  }
  return longest;
}
