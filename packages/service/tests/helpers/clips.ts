export function bytes(...parts: (number[] | Uint8Array)[]): Uint8Array {
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

export function uint(value: number, width: number): number[] {
  return Array.from({ length: width }, (_, index) => Math.floor(value / 256 ** (width - 1 - index)) % 256);
}

export function element(id: number[], body: Uint8Array): Uint8Array {
  return bytes(id, [0x01], uint(body.length, 7), body);
}

export function unsized(id: number[], body: Uint8Array): Uint8Array {
  return bytes(id, [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], body);
}

export function float64(value: number): Uint8Array {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return new Uint8Array(view.buffer);
}

export interface WebmBlock {
  relative: number;
  frames?: number;
  blockDuration?: number;
}

export function unsizedCluster(firstChild: number[]): Uint8Array {
  return bytes([0x1f, 0x43, 0xb6, 0x75, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], firstChild);
}

export function webm(options: { scale?: number; declared?: number; defaultDuration?: number; trackCount?: number; clusters: { timecode: number; blocks: WebmBlock[]; timecodes?: "first" | "after" | "none" | "twice" }[] }): Uint8Array {
  const info = [element([0x2a, 0xd7, 0xb1], bytes(uint(options.scale ?? 1_000_000, 4)))];
  if (options.declared !== undefined) {
    info.push(element([0x44, 0x89], float64(options.declared)));
  }
  const entry = element([0xae], element([0x23, 0xe3, 0x83], bytes(uint(options.defaultDuration ?? 0, 4))));
  const tracks = element([0x16, 0x54, 0xae, 0x6b], bytes(...Array.from({ length: options.trackCount ?? 1 }, () => entry)));
  const clusters = options.clusters.map((cluster) => {
    const blocks = cluster.blocks.map((block) => {
      const lacing = block.frames ?? 1;
      let payload = bytes([0x81], uint(block.relative & 0xffff, 2), [0x80], [1, 2, 3]);
      if (lacing > 1) {
        payload = bytes([0x81], uint(block.relative & 0xffff, 2), [0x82, lacing - 1], [1, 2, 3]);
      }
      if (block.blockDuration === undefined) {
        return element([0xa3], payload);
      }
      return element([0xa0], bytes(element([0xa1], payload), element([0x9b], bytes(uint(block.blockDuration, 4)))));
    });
    const stamp = element([0xe7], bytes(uint(cluster.timecode, 4)));
    const orders = { first: [stamp, ...blocks], after: [...blocks, stamp], none: blocks, twice: [stamp, stamp, ...blocks] };
    return unsized([0x1f, 0x43, 0xb6, 0x75], bytes(...orders[cluster.timecodes ?? "first"]));
  });
  return bytes(element([0x1a, 0x45, 0xdf, 0xa3], bytes(element([0x42, 0x82], new TextEncoder().encode("webm")))), unsized([0x18, 0x53, 0x80, 0x67], bytes(element([0x15, 0x49, 0xa9, 0x66], bytes(...info)), tracks, ...clusters)));
}

export function box(type: string, ...body: (number[] | Uint8Array)[]): Uint8Array {
  const inner = bytes(...body);
  return bytes(uint(inner.length + 8, 4), [...type].map((character) => character.charCodeAt(0)), inner);
}

export function header(timescale: number, duration: number): number[] {
  return [0, 0, 0, 0, ...uint(0, 8), ...uint(timescale, 4), ...uint(duration, 4), ...Array.from({ length: 20 }, () => 0)];
}

function trackRun(fragment: { durations?: number[]; samples?: number }): Uint8Array {
  if (fragment.durations) {
    return box("trun", [0, 0, 0x01, 0x00], uint(fragment.durations.length, 4), ...fragment.durations.map((duration) => uint(duration, 4)));
  }
  return box("trun", [0, 0, 0x00, 0x00], uint(fragment.samples ?? 0, 4));
}

function sampleTableOf(entries: [number, number][] | undefined): Uint8Array[] {
  if (!entries) {
    return [];
  }
  return [box("minf", box("stbl", box("stts", [0, 0, 0, 0], uint(entries.length, 4), ...entries.flatMap(([count, delta]) => [uint(count, 4), uint(delta, 4)]))))];
}

function fragmentTiming(fragment: { base?: number; durations?: number[]; samples?: number; decodeTimeLast?: boolean }): Uint8Array[] {
  if (fragment.decodeTimeLast) {
    return [trackRun(fragment), ...decodeTime(fragment.base)];
  }
  return [...decodeTime(fragment.base), trackRun(fragment)];
}

function decodeTime(base: number | undefined): Uint8Array[] {
  if (base === undefined) {
    return [];
  }
  return [box("tfdt", [0, 0, 0, 0], uint(base, 4))];
}

export function mp4(options: {
  movie: [number, number];
  media: [number, number];
  defaultSampleDuration?: number;
  sampleTable?: [number, number][];
  fragments?: { base?: number; durations?: number[]; samples?: number; decodeTimeLast?: boolean }[];
}): Uint8Array {
  const trak = box("trak", box("tkhd", [0, 0, 0, 0], uint(0, 8), uint(1, 4)), box("mdia", box("mdhd", header(...options.media)), ...sampleTableOf(options.sampleTable)));
  const moov = box("moov", box("mvhd", header(...options.movie)), trak, box("mvex", box("trex", [0, 0, 0, 0], uint(1, 4), uint(1, 4), uint(options.defaultSampleDuration ?? 0, 4), uint(0, 4), uint(0, 4))));
  const fragments = (options.fragments ?? []).map((fragment) =>
    box("moof", box("traf", box("tfhd", [0, 0, 0, 0], uint(1, 4)), ...fragmentTiming(fragment))),
  );
  return bytes(box("ftyp", [..."isom"].map((character) => character.charCodeAt(0)), uint(0, 4)), moov, ...fragments);
}
