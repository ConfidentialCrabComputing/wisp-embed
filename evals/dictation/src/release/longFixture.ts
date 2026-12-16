import { createHash } from "node:crypto";
import type { Clip } from "../dataset.js";
import { normalize, referenceVariants, units, usesCharacters } from "../normalization.js";
import { pcmBytesPerSecond } from "../realtime/pcm.js";

export interface FixturePart {
  clipID: string;
  startMs: number;
  endMs: number;
  firstUnit: number;
  unitCount: number;
}

export interface LongFixture {
  language: string;
  pcm: Buffer;
  reference: string;
  referenceUnits: string[];
  referenceBytes: number;
  parts: FixturePart[];
  durationMs: number;
  sha256: string;
}

export interface FixtureOptions {
  language: string;
  clips: Clip[];
  pcmOf: (clip: Clip) => Promise<Buffer>;
  targetReferenceBytes: number;
  silenceMs: number;
  preferredReference: (clip: Clip) => string | undefined;
}

export function chosenReference(clip: Clip, preferred: string | undefined, language: string): string {
  const variants = referenceVariants(clip.reference).map((variant) => normalize(variant, language));
  if (preferred !== undefined && variants.includes(preferred)) {
    return preferred;
  }
  return variants[0] ?? "";
}

function joined(parts: string[], language: string): string {
  if (usesCharacters(language)) {
    return parts.join("");
  }
  return parts.filter((part) => part !== "").join(" ");
}

/*
 * Builds one long dictation for a language: its clips in clipID order,
 * looped, each followed by silence, until the normalized reference reaches
 * the target in UTF-8 bytes (the text cap counts bytes, so Cyrillic stops at
 * about half the duration of a Latin script). Each part records where its
 * audio and its reference units sit, so errors can be charged to windows of
 * time. The hash covers the order, the silence, the PCM and the reference.
 */
export async function buildLongFixture(options: FixtureOptions): Promise<LongFixture> {
  const clips = options.clips.filter((clip) => clip.language === options.language).sort((left, right) => left.clipID.localeCompare(right.clipID));
  if (clips.length === 0) {
    throw new Error(`No clip in ${options.language}`);
  }
  const silence = Buffer.alloc((pcmBytesPerSecond * options.silenceMs) / 1000);
  const hash = createHash("sha256").update(`${options.language}:${options.silenceMs}:${options.targetReferenceBytes}`);
  const buffers: Buffer[] = [];
  const references: string[] = [];
  const parts: FixturePart[] = [];
  let bytes = 0;
  let unitCount = 0;
  let index = 0;
  let passStartBytes = 0;
  while (Buffer.byteLength(joined(references, options.language), "utf8") < options.targetReferenceBytes) {
    if (index > 0 && index % clips.length === 0) {
      const reached = Buffer.byteLength(joined(references, options.language), "utf8");
      if (reached === passStartBytes) {
        throw new Error(`The ${options.language} references are empty once normalized`);
      }
      passStartBytes = reached;
    }
    const clip = clips[index % clips.length];
    index += 1;
    if (!clip) {
      break;
    }
    const pcm = await options.pcmOf(clip);
    const reference = chosenReference(clip, options.preferredReference(clip), options.language);
    const clipUnits = units(reference, options.language);
    const startMs = (bytes / pcmBytesPerSecond) * 1000;
    buffers.push(pcm, silence);
    bytes += pcm.length + silence.length;
    references.push(reference);
    parts.push({ clipID: clip.clipID, startMs, endMs: startMs + (pcm.length / pcmBytesPerSecond) * 1000, firstUnit: unitCount, unitCount: clipUnits.length });
    unitCount += clipUnits.length;
    hash.update(clip.clipID).update(pcm).update(reference);
  }
  const reference = joined(references, options.language);
  return {
    language: options.language,
    pcm: Buffer.concat(buffers),
    reference,
    referenceUnits: units(reference, options.language),
    referenceBytes: Buffer.byteLength(reference, "utf8"),
    parts,
    durationMs: (bytes / pcmBytesPerSecond) * 1000,
    sha256: hash.digest("hex"),
  };
}

export function windowBoundaries(parts: FixturePart[], windowMs: number): number[] {
  const boundaries: number[] = [];
  let next = windowMs;
  for (const part of parts) {
    if (part.startMs >= next) {
      boundaries.push(part.firstUnit);
      while (next <= part.startMs) {
        next += windowMs;
      }
    }
  }
  return boundaries;
}
