import { readSSE } from "@usewisp/embed-protocol/sse";
import { describe, expect, it } from "vitest";
import { createRealtimeEvents } from "../src/realtimeEvents.js";

const readers = new WeakMap<Response, AsyncGenerator<{ data: string }>>();

async function take(response: Response, count: number): Promise<unknown[]> {
  const events: unknown[] = [];
  let reader = readers.get(response);
  if (!reader && response.body) {
    reader = readSSE(response.body);
    readers.set(response, reader);
  }
  while (reader && events.length < count) {
    const next = await reader.next();
    if (next.done) {
      break;
    }
    events.push(JSON.parse(next.value.data));
  }
  return events;
}

async function all(response: Response): Promise<unknown[]> {
  return take(response, Number.POSITIVE_INFINITY);
}

describe("the events of a realtime dictation", () => {
  it("sends the text from the offset its change starts at, merged over 50 ms, with growing IDs", async () => {
    const events = createRealtimeEvents();
    events.setText("Bon");
    const stream = events.stream(0);
    expect(await take(stream, 1)).toEqual([{ type: "partial", eventID: 1, offset: 0, text: "Bon" }]);
    const next = take(stream, 1);
    events.setText("Bonjour");
    events.setText("Bonjour à");
    expect(await next).toEqual([{ type: "partial", eventID: 3, offset: 3, text: "jour à" }]);
    events.setText("Bonsoir");
    events.close();
  });

  it("on a resume, sends one partial from the first unread change, then every later control and terminal event, and closes after the terminal one", async () => {
    const events = createRealtimeEvents();
    events.setText("Créer");
    await take(events.stream(0), 1);
    events.setText("Créer un");
    events.setText("Créer un lien");
    events.control("idle");
    events.commit();
    events.fail("providerFailed");
    expect(await all(events.stream(1))).toEqual([
      { type: "partial", eventID: 3, offset: 5, text: " un lien" },
      { type: "idle", eventID: 4 },
      { type: "commit", eventID: 5 },
      { type: "failed", eventID: 6, reason: "providerFailed" },
    ]);
    expect(await all(events.stream(4))).toEqual([
      { type: "commit", eventID: 5 },
      { type: "failed", eventID: 6, reason: "providerFailed" },
    ]);
  });

  it("sends no partial once the final text replaces them, and nothing a resume already applied", async () => {
    const events = createRealtimeEvents();
    events.setText("Bonjour");
    events.commit();
    events.finish("Bonjour.", true);
    expect(await all(events.stream(0))).toEqual([
      { type: "commit", eventID: 2 },
      { type: "final", eventID: 3, text: "Bonjour.", confirmed: true },
    ]);
    expect(events.terminal()).toEqual({ type: "final", eventID: 3, text: "Bonjour.", confirmed: true });
    const unread = createRealtimeEvents();
    unread.setText("Hola");
    const stream = unread.stream(1);
    const later = take(stream, 1);
    unread.control("limit");
    expect(await later).toEqual([{ type: "limit", eventID: 2 }]);
    unread.close();
  });

  it("counts the text it keeps in UTF-16 bytes, the partial text after a failure as well", () => {
    const events = createRealtimeEvents();
    events.setText("Bonjour");
    events.fail("providerFailed");
    expect(events.keptBytes()).toBe(14);
  });

  it("closes a stream whose cursor is ahead of every event once the terminal event comes", async () => {
    const events = createRealtimeEvents();
    const ahead = all(events.stream(50));
    events.setText("Bonjour");
    events.fail("providerFailed");
    expect(await ahead).toEqual([]);
  });

  it("closes at once a resume that names the terminal event", async () => {
    const events = createRealtimeEvents();
    events.setText("Bonjour");
    events.finish("Bonjour", true);
    expect(await all(events.stream(2))).toEqual([]);
  });

  it("ends the stream before when a new one starts", async () => {
    const events = createRealtimeEvents();
    const first = events.stream(0);
    events.stream(0);
    expect(await all(first)).toEqual([]);
    events.close();
  });
});
