import type { ClipMediaType } from "@usewisp/embed-protocol/dictation";
import { Unreadable } from "./clipBytes.js";
import { mp4Seconds } from "./clipMp4.js";
import { webmSeconds } from "./clipWebm.js";

const ebmlMagic = [0x1a, 0x45, 0xdf, 0xa3];
const ftyp = [0x66, 0x74, 0x79, 0x70];

function startsWith(bytes: Uint8Array, offset: number, expected: number[]): boolean {
  return expected.every((value, index) => bytes[offset + index] === value);
}

export function hasClipSignature(mediaType: ClipMediaType, bytes: Uint8Array): boolean {
  if (mediaType === "audio/webm") {
    return startsWith(bytes, 0, ebmlMagic);
  }
  return startsWith(bytes, 4, ftyp);
}

export function clipSeconds(mediaType: ClipMediaType, bytes: Uint8Array): number | undefined {
  try {
    let seconds = mp4Seconds;
    if (mediaType === "audio/webm") {
      seconds = webmSeconds;
    }
    const measured = seconds(bytes);
    if (!Number.isFinite(measured) || measured <= 0) {
      return undefined;
    }
    return measured;
  } catch (error) {
    if (error instanceof Unreadable || error instanceof RangeError) {
      return undefined;
    }
    throw error;
  }
}
