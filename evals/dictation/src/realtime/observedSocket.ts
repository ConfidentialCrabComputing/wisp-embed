import { z } from "zod";
import type { Clock } from "./pcm.js";
import type { RealtimeSocket } from "./protocol.js";

export interface CloseRecord {
  code: number;
  by: "client" | "server";
  atMs: number;
}

export interface Observed {
  socket: RealtimeSocket;
  sessionID: () => string | null;
  events: Record<string, number>;
  send: (event: object) => void;
  waitFor: (type: string, ms: number) => Promise<boolean>;
  waitClose: (ms: number) => Promise<boolean>;
  close: () => void;
  closeRecord: () => CloseRecord | null;
}

const observedEventSchema = z.looseObject({ type: z.string(), id: z.string().optional() });

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function observe(socket: RealtimeSocket, clock: Clock): Observed {
  const origin = clock.now();
  const events: Record<string, number> = {};
  const waiters = new Set<() => void>();
  let sessionID: string | null = null;
  let closedByClient = false;
  let closed: CloseRecord | null = null;
  const wake = () => {
    for (const waiter of [...waiters]) {
      waiter();
    }
  };
  socket.onMessage((text) => {
    const event = observedEventSchema.safeParse(parseJSON(text));
    let type = "unparsed";
    if (event.success) {
      type = event.data.type;
    }
    if (event.success && type === "session.created" && event.data.id !== undefined) {
      sessionID = event.data.id;
    }
    events[type] = (events[type] ?? 0) + 1;
    wake();
  });
  socket.onClose((code) => {
    let by: "client" | "server" = "server";
    if (closedByClient) {
      by = "client";
    }
    closed = { code, by, atMs: Math.round(clock.now() - origin) };
    wake();
  });
  socket.onError(() => undefined);
  const until = (done: () => boolean, ms: number) =>
    new Promise<boolean>((resolve) => {
      if (done()) {
        resolve(true);
        return;
      }
      const check = () => {
        if (done()) {
          finish(true);
        }
      };
      const timer = setTimeout(() => finish(false), ms);
      const finish = (result: boolean) => {
        clearTimeout(timer);
        waiters.delete(check);
        resolve(result);
      };
      waiters.add(check);
    });
  return {
    socket,
    sessionID: () => sessionID,
    events,
    send: (event) => socket.send(JSON.stringify(event)),
    waitFor: (type, ms) => until(() => (events[type] ?? 0) > 0, ms),
    waitClose: (ms) => until(() => closed !== null, ms),
    close: () => {
      closedByClient = true;
      socket.close();
    },
    closeRecord: () => closed,
  };
}
