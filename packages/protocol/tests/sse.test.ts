import { describe, expect, it } from "vitest";
import { readSSE, sseFrame } from "../src/sse.js";

function streamOf(parts: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const part of parts) {
        controller.enqueue(encoder.encode(part));
      }
      controller.close();
    },
  });
}

async function collect(parts: string[]) {
  const events = [];
  for await (const event of readSSE(streamOf(parts))) {
    events.push(event);
  }
  return events;
}

describe("readSSE", () => {
  it("reads ids, named events, comments and multi-line data across split chunks and line endings, and drops an event the stream ends inside", async () => {
    expect(await collect([": keep-alive\r\n\r\nid: 1\r\ndata: {\"a\"", ":1}\r\n\r\nevent: metadata\rdata: x\r\rid: 2\ndata: one\ndata: two\n\n", "data: last"])).toEqual([
      { event: "message", eventID: "1", data: '{"a":1}' },
      { event: "metadata", data: "x" },
      { event: "message", eventID: "2", data: "one\ntwo" },
    ]);
  });

  it("dispatches a last event closed by carriage returns only", async () => {
    expect(await collect(["data: a\r\r", "data: [DONE]\r\r"])).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "[DONE]" },
    ]);
  });

  it("writes frames it can read back", async () => {
    expect(await collect([sseFrame("7", '{"seq":7}')])).toEqual([{ event: "message", eventID: "7", data: '{"seq":7}' }]);
  });

  it("cancels the stream when the reader stops early", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: a\n\ndata: b\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const event of readSSE(stream)) {
      expect(event.data).toBe("a");
      break;
    }
    expect(cancelled).toBe(true);
  });
});
