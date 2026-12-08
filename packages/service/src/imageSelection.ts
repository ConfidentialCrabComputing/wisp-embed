import type { StoredEntry } from "./conversations.js";
import { describedImages } from "./entryCodec.js";
import type { ImageDescription } from "./entryCodec.js";
import { base64Length, dataURLPrefix } from "./imageCheck.js";
import { answeredTurns, isReplayedMessage } from "./requestAssembly.js";

const shownMessages = 5;
export const imageDataBudget = 16_000_000;

export function dataURLBytes(image: Pick<ImageDescription, "mediaType" | "byteLength">): number {
  return dataURLPrefix(image.mediaType).length + base64Length(image.byteLength);
}

export function imagesWithinBudget(imageBytes: number): number {
  return Math.floor(imageDataBudget / dataURLBytes({ mediaType: "image/jpeg", byteLength: imageBytes }));
}

/*
 * The End User messages whose images the model is shown: of the latest five
 * replayed messages that carry images, newest first, whole messages as long
 * as their image data adds up to at most 16 MB, so that the request stays
 * within wisp-proxy's 20 MB limit. The latest End User message, the one the
 * current Turn answers, always keeps its images, also during its tool
 * rounds.
 */
export function shownImageMessages(entries: StoredEntry[], currentTurnID: string): StoredEntry[] {
  const answered = answeredTurns(entries);
  const replayed = entries.filter((entry) => isReplayedMessage(entry, answered, currentTurnID));
  const latest = replayed.at(-1);
  const candidates = replayed.filter((entry) => describedImages(entry.content).length > 0).slice(-shownMessages);
  const shown: StoredEntry[] = [];
  let total = 0;
  for (const entry of candidates.reverse()) {
    total += describedImages(entry.content).reduce((sum, image) => sum + dataURLBytes(image), 0);
    if (entry !== latest && total > imageDataBudget) {
      return shown;
    }
    shown.push(entry);
  }
  return shown;
}
