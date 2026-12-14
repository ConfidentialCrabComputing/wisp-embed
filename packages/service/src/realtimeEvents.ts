import type { RealtimeEvent, RealtimeFailureReason } from "@usewisp/embed-protocol/realtimeDictation";
import { sseFrame } from "@usewisp/embed-protocol/sse";

type Control = { type: "idle" | "limit"; id: number };
type Terminal = { type: "final"; id: number; text: string; confirmed: boolean } | { type: "failed"; id: number; reason: RealtimeFailureReason };

export interface RealtimeEvents {
  setText: (text: string) => void;
  control: (type: "idle" | "limit") => void;
  commit: () => void;
  finish: (text: string, confirmed: boolean) => void;
  fail: (reason: RealtimeFailureReason) => void;
  stream: (after: number) => Response;
  terminal: () => Terminal | undefined;
  keptBytes: () => number;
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
 * One stream at a time: a new one ends the one before.
 */
export function createRealtimeEvents(): RealtimeEvents {
  let nextID = 1;
  let text = "";
  let partialID = 0;
  let unreadFrom = 0;
  let sentPartial = { id: 0, changedFrom: 0 };
  let control: Control | undefined;
  let commitID: number | undefined;
  let terminal: Terminal | undefined;
  let notify: ((offset: number) => void) | undefined;
  let endCurrent: (() => void) | undefined;

  const changed = (offset: number) => notify?.(offset);

  const takeID = () => {
    const id = nextID;
    nextID += 1;
    return id;
  };

  const pending = (sentID: number, from: number): RealtimeEvent[] => {
    const events: RealtimeEvent[] = [];
    if (partialID > sentID && terminal?.type !== "final") {
      events.push({ type: "partial", id: partialID, offset: from, text: text.slice(from) });
    }
    if (control && control.id > sentID) {
      events.push(control);
    }
    if (commitID !== undefined && commitID > sentID) {
      events.push({ type: "commit", id: commitID });
    }
    if (terminal && terminal.id > sentID) {
      events.push(terminal);
    }
    return events.sort((left, right) => left.id - right.id);
  };

  const stream = (after: number): Response => {
    endCurrent?.();
    if (after >= partialID) {
      unreadFrom = text.length;
    } else if (after >= sentPartial.id) {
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
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (terminal && sentID >= terminal.id) {
          return controller.close();
        }
        let events = pending(sentID, from);
        while (events.length === 0 && !ended) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          wake = undefined;
          await new Promise((resolve) => setTimeout(resolve, coalesceMs));
          events = pending(sentID, from);
        }
        if (ended) {
          return controller.close();
        }
        for (const event of events) {
          controller.enqueue(encoder.encode(sseFrame(String(event.id), JSON.stringify(event))));
          sentID = event.id;
          if (event.type === "partial") {
            sentPartial = { id: event.id, changedFrom: text.length };
          }
        }
        from = text.length;
        if (terminal && sentID >= terminal.id) {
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
    control: (type) => {
      control = { type, id: takeID() };
      changed(text.length);
    },
    commit: () => {
      commitID = takeID();
      changed(text.length);
    },
    finish: (finalText, confirmed) => {
      text = finalText;
      terminal = { type: "final", id: takeID(), text: finalText, confirmed };
      changed(text.length);
    },
    fail: (reason) => {
      terminal = { type: "failed", id: takeID(), reason };
      changed(text.length);
    },
    stream,
    terminal: () => terminal,
    keptBytes: () => text.length * 2,
    close: () => endCurrent?.(),
  };
}
