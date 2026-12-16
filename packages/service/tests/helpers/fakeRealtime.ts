import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";

export interface RealtimeScript {
  refusal?: { status: number; code: string };
  bytesPerDelta: number;
  delta: string;
  finalText?: string;
  model: string;
}

export interface RealtimeCall {
  url: string;
  headers: IncomingHttpHeaders;
  bytes: number;
  ended: boolean;
  closed: boolean;
}

export interface FakeRealtime {
  calls: RealtimeCall[];
  script: RealtimeScript;
  handle: (incoming: IncomingMessage, response: ServerResponse) => void;
}

const defaultScript: RealtimeScript = { bytesPerDelta: 32_000, delta: "mot ", model: "voxtral-mini-4b-realtime" };

function line(value: object): string {
  return `${JSON.stringify(value)}\n`;
}

/*
 * wisp-proxy's realtime route as ConfidentialCrabComputing/wisp-proxy#77
 * answers it: 200 NDJSON as soon as the request's head arrives, a delta line
 * each time bytesPerDelta more audio came in, and a done line once the body
 * ends, while the body still streams.
 */
export function createFakeRealtime(): FakeRealtime {
  const calls: RealtimeCall[] = [];
  const state: FakeRealtime = {
    calls,
    script: { ...defaultScript },
    handle: (incoming, response) => {
      const call: RealtimeCall = { url: incoming.url ?? "", headers: incoming.headers, bytes: 0, ended: false, closed: false };
      calls.push(call);
      const script = state.script;
      if (script.refusal) {
        incoming.resume();
        response.writeHead(script.refusal.status, { "content-type": "application/json" }).end(JSON.stringify({ error: "refused", code: script.refusal.code }));
        return;
      }
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.flushHeaders();
      let text = "";
      let sinceDelta = 0;
      incoming.on("data", (part: Buffer) => {
        call.bytes += part.length;
        sinceDelta += part.length;
        while (sinceDelta >= script.bytesPerDelta) {
          sinceDelta -= script.bytesPerDelta;
          text += script.delta;
          response.write(line({ type: "delta", delta: script.delta }));
        }
      });
      incoming.on("end", () => {
        call.ended = true;
        const usage = { seconds: call.bytes / 32_000, cost: 0.002 };
        const router = { repo: "tinfoilsh/confidential-model-router", tag: "v0.0.184", digest: "949157686c08" };
        response.end(line({ type: "done", text: script.finalText ?? text, model: script.model, provider: "tinfoil", upstreamModel: script.model, router, usage }));
      });
      incoming.on("close", () => {
        call.closed = true;
      });
    },
  };
  return state;
}
