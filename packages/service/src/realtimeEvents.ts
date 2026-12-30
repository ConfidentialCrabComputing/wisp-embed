import type { RealtimeEvent, RealtimeFailureReason } from "@usewisp/embed-protocol/realtimeDictation";
import { sseFrame } from "@usewisp/embed-protocol/sse";

type Control = { type: "idle" | "limit"; eventID: number; retryAt?: string };
type Terminal = { type: "final"; eventID: number; text: string; confirmed: boolean } | { type: "failed"; eventID: number; reason: RealtimeFailureReason };

export interface RealtimeEvents {
  setText: (text: string) => void;
  control: (type: "idle" | "limit", retryAt?: string) => void;
  commit: () => void;
  finish: (text: string, confirmed: boolean) => void;
  fail: (reason: RealtimeFailureReason) => void;
  stream: (after: number, origin?: string) => Response;
  terminal: () => Terminal | undefined;
  keptBytes: () => number;
  closeOutside: (origins: readonly string[]) => void;
  close: () => void;
}

const coalesceMs = 50;
const encoder = new TextEncoder();

function sharedPrefix(before: string, after: string): number {
  let index = 0;
  while (index < before.length && index < after.length && before.charCodeAt(index) === after.charCodeAt(index)) {
    index += 1;
  }
  return index;
}

/*
 * The events of one realtime dictation, kept as state rather than a queue:
 * the text with the ID of its last change and, for the events not yet read,
 * one offset into it, plus the first offset changed since the last partial
 * event sent, so a resume after that event starts there; the idle or limit
 * event, the commit event and the final or failed event. A stream after an ID sends, in ID order, one partial event
 * from the unread offset to the end of the text (none once the final text is
 * there), then every later control and terminal event, and goes on with new
 * changes merged over 50 ms. Naming an ID acknowledges every event up to it.
 * One stream at a time: a new one ends the one before. closeOutside ends
 * the stream of an origin no longer allowed.
 */
export function createRealtimeEvents(): RealtimeEvents {
  let nextID = 1;
  let text = "";
  let partialID = 0;
  let unreadFrom = 0;
  let sentPartial = { eventID: 0, changedFrom: 0 };
  let control: Control | undefined;
  let commitID: number | undefined;
  let terminal: Terminal | undefined;
  let notify: ((offset: number) => void) | undefined;
  let endCurrent: (() => void) | undefined;
  let currentOrigin: string | undefined;

  const changed = (offset: number) => notify?.(offset);

  const takeID = () => {
    const eventID = nextID;
    nextID += 1;
    return eventID;
  };

  const pending = (sentID: number, from: number): RealtimeEvent[] => {
    const events: RealtimeEvent[] = [];
    if (partialID > sentID && terminal?.type !== "final") {
      events.push({ type: "partial", eventID: partialID, offset: from, text: text.slice(from) });
    }
    if (control && control.eventID > sentID) {
      events.push(control);
    }
    if (commitID !== undefined && commitID > sentID) {
      events.push({ type: "commit", eventID: commitID });
    }
    if (terminal && terminal.eventID > sentID) {
      events.push(terminal);
    }
    return events.sort((left, right) => left.eventID - right.eventID);
  };

  const stream = (after: number, origin?: string): Response => {
    endCurrent?.();
    currentOrigin = origin;
    if (after >= partialID) {
      unreadFrom = text.length;
    } else if (after >= sentPartial.eventID) {
      unreadFrom = sentPartial.changedFrom;
    }
    let sentID = after;
    let from = unreadFrom;
    let wake: (() => void) | undefined;
    let ended = false;
    const end = () => {
      ended = true;
      wake?.();
    };
    endCurrent = end;
    notify = (offset) => {
      from = Math.min(from, offset);
      wake?.();
    };
    const past = () => terminal !== undefined && sentID >= terminal.eventID;
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        let events = pending(sentID, from);
        while (events.length === 0 && !ended && !past()) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          await new Promise((resolve) => setTimeout(resolve, coalesceMs));
          events = pending(sentID, from);
        }
        if (ended || events.length === 0) {
          return controller.close();
        }
        for (const event of events) {
          controller.enqueue(encoder.encode(sseFrame(String(event.eventID), JSON.stringify(event))));
          sentID = event.eventID;
          if (event.type === "partial") {
            sentPartial = { eventID: event.eventID, changedFrom: text.length };
          }
        }
        from = text.length;
        if (past()) {
          controller.close();
        }
      },
      cancel: end,
    });
    return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" } });
  };

  return {
    setText: (next) => {
      if (next === text) {
        return;
      }
      const offset = sharedPrefix(text, next);
      text = next;
      partialID = takeID();
      unreadFrom = Math.min(unreadFrom, offset);
      sentPartial.changedFrom = Math.min(sentPartial.changedFrom, offset);
      changed(offset);
    },
    control: (type, retryAt) => {
      control = { type, eventID: takeID() };
      if (retryAt !== undefined) {
        control.retryAt = retryAt;
      }
      changed(text.length);
    },
    commit: () => {
      commitID = takeID();
      changed(text.length);
    },
    finish: (finalText, confirmed) => {
      text = finalText;
      terminal = { type: "final", eventID: takeID(), text: finalText, confirmed };
      changed(text.length);
    },
    fail: (reason) => {
      terminal = { type: "failed", eventID: takeID(), reason };
      changed(text.length);
    },
    stream,
    terminal: () => terminal,
    keptBytes: () => text.length * 2,
    closeOutside: (origins) => {
      if (currentOrigin !== undefined && !origins.includes(currentOrigin)) {
        endCurrent?.();
      }
    },
    close: () => endCurrent?.(),
  };
}
