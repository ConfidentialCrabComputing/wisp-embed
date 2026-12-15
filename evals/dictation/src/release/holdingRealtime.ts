import type { IncomingMessage, ServerResponse } from "node:http";

export interface HoldingRealtime {
  mode: "flow" | "hold";
  calls: number;
  handle: (incoming: IncomingMessage, response: ServerResponse) => void;
}

const deltaDelayMs = 300;
const model = "voxtral-mini-4b-realtime";
const router = { repo: "tinfoilsh/confidential-model-router", tag: "v0.0.184", digest: "949157686c08" };

function line(value: object): string {
  return `${JSON.stringify(value)}\n`;
}

/*
 * wisp-proxy's realtime route for the memory measure: 200 NDJSON at once,
 * then every delta 300 ms later. In flow mode it reads the audio and answers
 * the done line with the deltas' text once the body ends; in hold mode it
 * never reads the body, so the service's audio piles up behind the socket.
 */
export function createHoldingRealtime(deltas: string[]): HoldingRealtime {
  const state: HoldingRealtime = {
    mode: "flow",
    calls: 0,
    handle: (incoming, response) => {
      state.calls += 1;
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.flushHeaders();
      let deltasSent = false;
      const sendDeltas = () => {
        if (!deltasSent) {
          deltasSent = true;
          response.write(deltas.map((delta) => line({ type: "delta", delta })).join(""));
        }
      };
      const timer = setTimeout(sendDeltas, deltaDelayMs);
      response.on("close", () => clearTimeout(timer));
      if (state.mode === "hold") {
        return;
      }
      let bytes = 0;
      incoming.on("data", (part: Buffer) => {
        bytes += part.length;
      });
      incoming.on("end", () => {
        clearTimeout(timer);
        sendDeltas();
        const usage = { seconds: bytes / 32_000, cost: 0.002 };
        response.end(line({ type: "done", text: deltas.join(""), model, provider: "tinfoil", upstreamModel: model, router, usage }));
      });
    },
  };
  return state;
}
