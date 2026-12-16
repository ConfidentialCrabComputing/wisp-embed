import { sseFrame } from "@usewisp/embed-protocol/sse";
import type { LimitScope, StreamFailureReason, ToolCall } from "@usewisp/embed-protocol/turn";

const maxQueuedBytes = 1024 * 1024;

export type UnsequencedEvent =
  | { kind: "turn.started"; turnID: string }
  | { kind: "text.delta"; text: string }
  | ({ kind: "tool.call" } & ToolCall)
  | { kind: "turn.completed" }
  | { kind: "turn.toolResultsRequired" }
  | { kind: "turn.failed"; failure: { reason: StreamFailureReason } }
  | { kind: "turn.limit"; scope: LimitScope; retryAt: string };

export type Send = (event: UnsequencedEvent) => void;

const encoder = new TextEncoder();

/*
 * Answers with a server-sent event stream fed by produce, without ever making
 * produce wait for the browser: frames are queued in order, and a browser that
 * leaves or lets more than 1 MB pile up is detached. The Turn itself carries
 * on, so its outcome is stored whatever happens to the connection. A comment
 * line goes out first, so the headers leave before the first event.
 */
export function sseResponse(produce: (send: Send) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({}, new ByteLengthQueuingStrategy({ highWaterMark: maxQueuedBytes }));
  const writer = writable.getWriter();
  let detached = false;
  const detach = () => {
    if (!detached) {
      detached = true;
      void writer.abort().catch(() => undefined);
    }
  };
  writer.closed.catch(detach);
  let seq = 0;
  const send: Send = (event) => {
    seq += 1;
    if (detached) {
      return;
    }
    void writer.write(encoder.encode(sseFrame(String(seq), JSON.stringify({ seq, ...event })))).catch(detach);
    if ((writer.desiredSize ?? 0) < 0) {
      detach();
    }
  };
  void writer.write(encoder.encode(":\n\n")).catch(detach);
  void produce(send)
    .catch(() => undefined)
    .finally(() => {
      if (!detached) {
        void writer.close().catch(() => undefined);
      }
    });
  return new Response(readable, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" },
  });
}
