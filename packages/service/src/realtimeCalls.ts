import type { RealtimeRefusal } from "@usewisp/embed-protocol/realtimeDictation";
import type { RealtimeMemory } from "./realtimeMemory.js";
import type { LiveCall, RealtimeEntry } from "./realtimeOwner.js";
import type { RealtimeStream } from "./realtimeStream.js";

/*
 * The calls on a known realtime dictation: live finds the stream that a chunk
 * or a stop goes to, and events gives its events, also those that an ended
 * dictation keeps. Both check the acceptance and the origins kept at the
 * start. Once a caller reads past the final or failed event, that kept result
 * and its memory charge go.
 */
export function createCallAccess(entries: Map<string, RealtimeEntry>, memory: RealtimeMemory) {
  const live = (call: LiveCall): RealtimeStream | RealtimeRefusal | "originNotAllowed" => {
    const entry = entries.get(call.owner.key);
    if (!entry) {
      return "dictationNotFound";
    }
    if (entry.acceptanceID !== call.acceptanceID || entry.state === "opening") {
      return "acceptanceMismatch";
    }
    if (call.origin !== undefined && !entry.origins.includes(call.origin)) {
      return "originNotAllowed";
    }
    if (entry.state === "ended") {
      return "dictationEnded";
    }
    return entry.stream;
  };

  const events = (call: LiveCall, after: number): Response | RealtimeRefusal | "originNotAllowed" => {
    const entry = entries.get(call.owner.key);
    if (entry?.state === "ended" && entry.events && entry.acceptanceID === call.acceptanceID) {
      if (call.origin !== undefined && !entry.origins.includes(call.origin)) {
        return "originNotAllowed";
      }
      const response = entry.events.stream(after, call.origin);
      const terminal = entry.events.terminal();
      if (terminal && after >= terminal.eventID) {
        entry.events = undefined;
        memory.release(call.owner.key);
      }
      return response;
    }
    const stream = live(call);
    if (typeof stream === "string") {
      if (stream === "dictationEnded" || stream === "dictationNotFound") {
        return "dictationExpired";
      }
      return stream;
    }
    return stream.events.stream(after, call.origin);
  };

  return { live, events };
}
