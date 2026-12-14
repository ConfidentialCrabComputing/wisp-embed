import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { clipIDOf, consentText, containerOf, copyControls, defaultHumanDirectory, humanPhrases, missingParts, readState, speakerSchema, writeState } from "./humanDataset.js";
import { humanPage } from "./humanPage.js";

const maxClipBytes = 10 * 1024 * 1024;

export interface HumanRecorder {
  url: string;
  close: () => Promise<void>;
}

async function body(req: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxClipBytes) {
      return undefined;
    }
    chunks.push(Buffer.from(chunk as Buffer));
  }
  return Buffer.concat(chunks);
}

function reply(res: ServerResponse, status: number, payload: string | object): void {
  if (typeof payload === "string") {
    res.writeHead(status, { "content-type": "text/plain" });
    res.end(payload);
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

/*
 * Serves the recording page on 127.0.0.1 and stores each clip in the given
 * directory, outside the repository. A POST needs the launch token and the
 * page's own Origin; a clip needs a consent from its speaker first.
 */
export async function startHumanRecorder(options: { port: number; directory: string; token: string }): Promise<HumanRecorder> {
  mkdirSync(path.join(options.directory, "clips"), { recursive: true });
  copyControls(options.directory);
  let origin = "";
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", origin);
    if (req.headers.host !== new URL(origin).host) {
      reply(res, 403, "Wrong host");
      return;
    }
    if (req.method === "GET" && url.pathname === "/" && url.searchParams.get("token") === options.token) {
      res.writeHead(200, { "content-type": "text/html", "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" });
      res.end(humanPage(options.token));
      return;
    }
    if (req.method !== "POST" || req.headers.origin !== origin || req.headers["x-recorder-token"] !== options.token) {
      reply(res, 403, "Forbidden");
      return;
    }
    const speaker = speakerSchema.safeParse(url.searchParams.get("speaker"));
    if (!speaker.success) {
      reply(res, 400, "The alias must be 2 to 20 lowercase letters or digits");
      return;
    }
    const state = readState(options.directory);
    if (url.pathname === "/consent") {
      const consents = state.consents.filter((consent) => consent.speaker !== speaker.data);
      const missing = writeState(options.directory, { ...state, consents: [...consents, { speaker: speaker.data, text: consentText, at: new Date().toISOString() }] });
      reply(res, 200, { missing });
      return;
    }
    const phrase = humanPhrases.find((candidate) => candidate.phraseID === url.searchParams.get("phraseID"));
    const container = containerOf(url.searchParams.get("mimeType") ?? "");
    const seconds = Number(url.searchParams.get("seconds"));
    if (url.pathname !== "/clips" || !phrase || !container || !(seconds > 0)) {
      reply(res, 400, "Unknown phrase, container or duration");
      return;
    }
    if (!state.consents.some((consent) => consent.speaker === speaker.data)) {
      reply(res, 403, "No consent from this speaker");
      return;
    }
    const audio = await body(req);
    if (!audio || audio.length === 0) {
      reply(res, 413, "The clip is empty or over 10 MB");
      return;
    }
    const clipID = clipIDOf(phrase, speaker.data, container);
    writeFileSync(path.join(options.directory, "clips", clipID), audio);
    const recording = { clipID, phraseID: phrase.phraseID, speaker: speaker.data, container, mimeType: url.searchParams.get("mimeType") ?? "", agent: (url.searchParams.get("agent") ?? "unknown browser").slice(0, 300), durationSeconds: seconds, recordedAt: new Date().toISOString() };
    const missing = writeState(options.directory, { ...state, recordings: [...state.recordings.filter((existing) => existing.clipID !== clipID), recording] });
    reply(res, 200, { missing });
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => reply(res, 500, String(error)));
  });
  await new Promise<void>((resolve) => server.listen(options.port, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: `${origin}/?token=${options.token}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.env.DICTATION_HUMAN_DIR ?? defaultHumanDirectory;
  const recorder = await startHumanRecorder({ port: Number(process.env.RECORDER_PORT ?? 4319), directory, token: randomBytes(16).toString("hex") });
  console.log(`Recordings go to ${directory}.\nOpen ${recorder.url} in Chrome, then in Safari for the MP4 latency passage. Ctrl-C to stop.\nStill missing: ${missingParts(readState(directory)).join(", ")}`);
}
