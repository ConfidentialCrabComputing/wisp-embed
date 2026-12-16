import { request as httpRequest } from "node:http";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import type { TranscriptionModel } from "./config.js";
import type { ProxySettings } from "./modelStream.js";
import { organizationHeader } from "./proxyFetch.js";

export type RealtimeOutcome = { kind: "done"; text: string } | { kind: "failed" };

export interface RealtimeUpstream {
  write: (audio: Uint8Array) => Promise<void>;
  commit: () => void;
  abort: () => void;
  outcome: Promise<RealtimeOutcome>;
}

export type RealtimeOpening = { kind: "accepted"; upstream: RealtimeUpstream } | { kind: "unavailable" };

export interface RealtimeCall {
  proxy: ProxySettings;
  model: TranscriptionModel;
  clerkOrganizationID: string | undefined;
  onDelta: (delta: string) => void;
  signal: AbortSignal;
}

const realtimePath = "/v1/audio/transcriptions/realtime";
const maxLineBytes = 256 * 1024;

const lineSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delta"), delta: z.string() }),
  z.object({
    type: z.literal("done"),
    text: z.string(),
    model: z.string(),
    provider: z.string(),
    upstreamModel: z.string(),
    router: z.object({ repo: z.string(), tag: z.string(), digest: z.string() }),
    usage: z.object({ seconds: z.number().nonnegative(), cost: z.number().nonnegative() }),
  }),
  z.object({ type: z.literal("error"), code: z.string() }),
]);

function sendRequest(call: RealtimeCall): ClientRequest {
  const url = new URL(`${call.proxy.proxyURL}${realtimePath}?model=${encodeURIComponent(call.model.modelID)}`);
  let send = httpRequest;
  if (url.protocol === "https:") {
    send = httpsRequest;
  }
  return send(url, {
    method: "POST",
    headers: { "x-wisp-proxy-auth": call.proxy.authorization, "content-type": "application/octet-stream", accept: "application/x-ndjson", ...organizationHeader(call.clerkOrganizationID) },
    signal: call.signal,
  });
}

/*
 * Reads wisp-proxy's NDJSON answer: delta lines go to onDelta, blank lines
 * are skipped, and the outcome is the one terminal line. A done line counts
 * only after the final commit, when it names the configured model, provider
 * and upstream model, and once the answer ends right after it; a malformed or
 * oversized line, any line after the done line, an error line or an answer
 * that ends without a done line is a failure.
 */
function readLines(response: IncomingMessage, call: RealtimeCall, committed: () => boolean): Promise<RealtimeOutcome> {
  return new Promise((resolve) => {
    let buffered = "";
    let settled = false;
    let doneText: string | undefined;
    const decoder = new TextDecoder();
    const settle = (outcome: RealtimeOutcome) => {
      if (settled) {
        response.destroy();
        return;
      }
      settled = true;
      resolve(outcome);
    };
    const take = (line: string) => {
      if (line.length > maxLineBytes) {
        return settle({ kind: "failed" });
      }
      if (line.trim() === "") {
        return;
      }
      const parsed = lineSchema.safeParse(JSON.parse(line));
      if (!parsed.success || settled || doneText !== undefined) {
        return settle({ kind: "failed" });
      }
      const value = parsed.data;
      if (value.type === "delta") {
        return call.onDelta(value.delta);
      }
      const named = value.type === "done" && value.model === call.model.modelID && value.provider === call.model.provider && value.upstreamModel === call.model.upstreamModel;
      if (value.type === "done" && named && committed()) {
        doneText = value.text;
        return;
      }
      settle({ kind: "failed" });
    };
    response.on("data", (part: Buffer) => {
      buffered += decoder.decode(part, { stream: true });
      let newline = buffered.indexOf("\n");
      try {
        while (newline >= 0) {
          take(buffered.slice(0, newline));
          buffered = buffered.slice(newline + 1);
          newline = buffered.indexOf("\n");
        }
      } catch {
        settle({ kind: "failed" });
      }
      if (buffered.length > maxLineBytes) {
        settle({ kind: "failed" });
        response.destroy();
      }
    });
    response.on("end", () => {
      if (doneText !== undefined && buffered.trim() === "") {
        return settle({ kind: "done", text: doneText });
      }
      settle({ kind: "failed" });
    });
    response.on("error", () => settle({ kind: "failed" }));
    response.on("close", () => settle({ kind: "failed" }));
  });
}

function upstreamOf(outgoing: ClientRequest, response: IncomingMessage, call: RealtimeCall): RealtimeUpstream {
  let committed = false;
  const write = (audio: Uint8Array) =>
    new Promise<void>((resolve, reject) => {
      if (outgoing.destroyed || committed) {
        return reject(new Error("The realtime request is closed"));
      }
      if (outgoing.write(audio)) {
        return resolve();
      }
      const settle = () => {
        outgoing.off("drain", settle);
        outgoing.off("close", settle);
        if (outgoing.destroyed) {
          return reject(new Error("The realtime request is closed"));
        }
        resolve();
      };
      outgoing.on("drain", settle);
      outgoing.on("close", settle);
    });
  const abort = () => {
    outgoing.destroy();
    response.destroy();
  };
  const commit = () => {
    committed = true;
    outgoing.end();
  };
  return { write, commit, abort, outcome: readLines(response, call, () => committed) };
}

/*
 * Opens one realtime dictation on wisp-proxy: a POST whose body is the audio,
 * streamed as it comes, and whose end is the final commit. It is accepted
 * once wisp-proxy answers 200 with NDJSON, which it does when Tinfoil's
 * socket is open; any other answer, a redirect, an unattested proxy or a
 * network error is unavailable.
 */
export function openRealtime(call: RealtimeCall): Promise<RealtimeOpening> {
  try {
    call.proxy.assertProxyAttested();
  } catch {
    return Promise.resolve({ kind: "unavailable" });
  }
  return new Promise((resolve) => {
    const outgoing = sendRequest(call);
    outgoing.flushHeaders();
    outgoing.on("error", () => resolve({ kind: "unavailable" }));
    outgoing.on("response", (response) => {
      const contentType = response.headers["content-type"] ?? "";
      if (response.statusCode === 200 && contentType.startsWith("application/x-ndjson")) {
        return resolve({ kind: "accepted", upstream: upstreamOf(outgoing, response, call) });
      }
      outgoing.destroy();
      resolve({ kind: "unavailable" });
    });
  });
}
