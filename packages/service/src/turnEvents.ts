import { sseFrame } from "@usewisp/embed-protocol/sse";
import type { LimitScope, ModelFailureDetail, StreamFailureReason, ToolCall, TurnTimings } from "@usewisp/embed-protocol/turn";

const maxQueuedBytes = 2 * 1024 * 1024;

export type UnsequencedEvent =
  | { kind: "turn.started"; turnID: string }
  | { kind: "text.delta"; text: string }
  | ({ kind: "tool.call" } & ToolCall)
  | { kind: "turn.completed"; timings?: TurnTimings }
  | { kind: "turn.toolResultsRequired"; timings?: TurnTimings }
  | { kind: "turn.failed"; failure: { reason: StreamFailureReason; detail?: ModelFailureDetail } }
  | { kind: "turn.limit"; scope: LimitScope; retryAt: string };

export type Send = (event: UnsequencedEvent) => void;

const encoder = new TextEncoder();

/*
 * Answers with a server-sent event stream fed by produce, without ever making
 * produce wait for the browser: frames are queued in order, and a browser that
 * leaves or lets more than 2 MB pile up is detached, room for the tool.call
 * events of a whole 1 MB answer, which all leave at once when it ends. The
 * Turn itself carries on, so its outcome is stored whatever happens to the
 * connection; onBrowserLeft runs once when the browser closes the stream,
 * not when it is detached for piling up. A comment line goes out first, so
 * the headers leave before the first event.
 */
export function sseResponse(produce: (send: Send) => Promise<void>, onBrowserLeft: () => void = () => undefined): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({}, new ByteLengthQueuingStrategy({ highWaterMark: maxQueuedBytes }));
  const writer = writable.getWriter();
  let detached = false;
  const detach = () => {
    if (!detached) {
      detached = true;
      void writer.abort().catch(() => undefined);
    }
  };
  const browserLeft = () => {
    if (!detached) {
      onBrowserLeft();
    }
    detach();
  };
  writer.closed.catch(browserLeft);
  let seq = 0;
  const send: Send = (event) => {
    seq += 1;
    if (detached) {
      return;
    }
    void writer.write(encoder.encode(sseFrame(String(seq), JSON.stringify({ seq, ...event })))).catch(browserLeft);
    if ((writer.desiredSize ?? 0) < 0) {
      detach();
    }
  };
  void writer.write(encoder.encode(":\n\n")).catch(browserLeft);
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
