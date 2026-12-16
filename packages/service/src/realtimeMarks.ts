import type { RealtimeEvents } from "./realtimeEvents.js";
import type { RealtimeMemory } from "./realtimeMemory.js";
import type { RealtimeAccess, RealtimeEntry } from "./realtimeOwner.js";

const markMs = 600_000;
const maxMarksPerEndUser = 16;

/*
 * The marks of ended realtime dictation IDs (ADR 0005, State): each is kept
 * 10 minutes, with the final or failed event it may still give, and an End
 * User keeps at most 16. Past 16, the oldest mark without a kept final text
 * goes first, then the oldest mark; the mark just added never goes.
 */
export function createMarks(entries: Map<string, RealtimeEntry>, memory: RealtimeMemory, now: () => number) {
  const marks = new Map<string, string[]>();

  const dropMark = (key: string, place: string) => {
    entries.delete(key);
    memory.release(key);
    const list = (marks.get(place) ?? []).filter((each) => each !== key);
    if (list.length === 0) {
      marks.delete(place);
      return;
    }
    marks.set(place, list);
  };

  const markEnded = (key: string, place: string, acceptanceID: string | undefined, events: RealtimeEvents | undefined, access: RealtimeAccess) => {
    entries.set(key, { state: "ended", acceptanceID, place, events, ...access, expiresAt: now() + markMs });
    const older = (marks.get(place) ?? []).filter((each) => each !== key);
    marks.set(place, [...older, key]);
    while (older.length >= maxMarksPerEndUser) {
      const withoutText = older.findIndex((each) => {
        const entry = entries.get(each);
        return entry?.state !== "ended" || entry.events?.terminal()?.type !== "final";
      });
      const [dropped = ""] = older.splice(Math.max(withoutText, 0), 1);
      dropMark(dropped, place);
    }
  };

  return { markEnded, dropMark };
}
