import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generatedSpecs, phraseSpecs } from "./phrases.js";
import { sampleRate, wavDirectory, wavHeaderBytes } from "./settings.js";
import { dataDirectory } from "../src/dataset.js";
import type { Clip } from "../src/dataset.js";

const clipDirectory = path.join(dataDirectory, "clips");
const port = Number(process.env.RECORDER_PORT ?? 4317);
const recordedTypes = new Map<string, string>();
let recorderAgent = "unknown browser";

interface Source {
  clipID: string;
  containers: Clip["container"][];
}

const sources: Source[] = [...phraseSpecs, ...generatedSpecs].map((spec) => ({ clipID: spec.clipID, containers: spec.containers }));

const page = `<!doctype html><meta charset="utf-8"><title>Dictation recorder</title>
<button id="start">Record every clip</button><pre id="status">idle</pre>
<script>
const status = document.getElementById("status");
function mimeFor(container) {
  if (container === "webm") return "audio/webm;codecs=opus";
  return ["audio/mp4;codecs=mp4a.40.2", "audio/mp4;codecs=opus", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
}
async function record(context, clipID, container) {
  const audio = await context.decodeAudioData(await (await fetch("/wav/" + clipID + ".wav")).arrayBuffer());
  const destination = context.createMediaStreamDestination();
  const recorder = new MediaRecorder(destination.stream, { mimeType: mimeFor(container) });
  const chunks = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  const stopped = new Promise((resolve) => (recorder.onstop = resolve));
  const source = context.createBufferSource();
  source.buffer = audio;
  source.connect(destination);
  const ended = new Promise((resolve) => (source.onended = resolve));
  recorder.start();
  source.start();
  await ended;
  await new Promise((resolve) => setTimeout(resolve, 300));
  recorder.stop();
  await stopped;
  const query = new URLSearchParams({ clipID, container, mimeType: recorder.mimeType, agent: navigator.userAgent });
  await fetch("/save?" + query, { method: "POST", body: new Blob(chunks) });
}
document.getElementById("start").onclick = async () => {
  const context = new AudioContext();
  const sources = await (await fetch("/sources.json")).json();
  for (const source of sources) {
    for (const container of source.containers) {
      status.textContent = "recording " + source.clipID + " " + container;
      await record(context, source.clipID, container);
    }
  }
  await fetch("/done", { method: "POST" });
  status.textContent = "done";
};
</script>`;

async function body(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function wavSeconds(clipID: string): number {
  const bytes = statSync(path.join(wavDirectory, `${clipID}.wav`)).size;
  return Math.round(((bytes - wavHeaderBytes) / (sampleRate * 2)) * 100) / 100;
}

function codecOf(mimeType: string): string {
  return /codecs=([^;]+)/.exec(mimeType)?.[1] ?? "unknown";
}

function manifestClips() {
  const phrases = phraseSpecs.flatMap((spec) =>
    spec.containers.map((container) => ({ spec, container, reference: spec.reference, voice: spec.voice, language: spec.language, source: `ElevenLabs eleven_multilingual_v2 voice ${spec.voice}` })),
  );
  const generated = generatedSpecs.flatMap((spec) =>
    spec.containers.map((container) => ({ spec, container, reference: "", voice: "none", language: "none", source: `generated ${spec.kind}` })),
  );
  return [...phrases, ...generated].map(({ spec, container, reference, voice, language, source }) => ({
    clipID: `${spec.clipID}.${container}`,
    language,
    file: `clips/${spec.clipID}.${container}`,
    container,
    codec: codecOf(recordedTypes.get(`${spec.clipID}.${container}`) ?? ""),
    durationSeconds: wavSeconds(spec.clipID),
    reference,
    voice,
    tags: spec.tags,
    provenance: {
      kind: "synthetic-tts",
      tool: `${source}, re-recorded through MediaRecorder in ${recorderAgent}`,
      consent: "not applicable: synthetic voice, no personal data",
    },
  }));
}

function writeManifest(): void {
  const manifest = { version: 1, clips: manifestClips(), latencyClipIDs: phraseSpecs.filter((spec) => spec.tags.includes("latency")).flatMap((spec) => spec.containers.map((container) => `${spec.clipID}.${container}`)) };
  writeFileSync(path.join(dataDirectory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://localhost:${port}`);
  if (url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html", "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY" });
    res.end(page);
    return;
  }
  if (url.pathname === "/sources.json") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(sources));
    return;
  }
  const wav = /^\/wav\/([\w-]+)\.wav$/.exec(url.pathname);
  if (wav) {
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(readFileSync(path.join(wavDirectory, `${wav[1]}.wav`)));
    return;
  }
  if (req.method === "POST" && req.headers.origin !== `http://127.0.0.1:${port}`) {
    res.writeHead(403);
    res.end();
    return;
  }
  if (url.pathname === "/save" && req.method === "POST") {
    const clipID = url.searchParams.get("clipID") ?? "";
    const container = url.searchParams.get("container") ?? "";
    if (!sources.some((source) => source.clipID === clipID && source.containers.some((expected) => expected === container))) {
      res.writeHead(400);
      res.end();
      return;
    }
    writeFileSync(path.join(clipDirectory, `${clipID}.${container}`), await body(req));
    recordedTypes.set(`${clipID}.${container}`, url.searchParams.get("mimeType") ?? "");
    recorderAgent = url.searchParams.get("agent") ?? recorderAgent;
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname === "/done" && req.method === "POST") {
    writeManifest();
    res.writeHead(204);
    res.end();
    console.log(`Recorded ${recordedTypes.size} clips; manifest written`);
    server.close();
    return;
  }
  res.writeHead(404);
  res.end();
}

mkdirSync(clipDirectory, { recursive: true });
const server = createServer((req, res) => void handle(req, res));
server.listen(port, "127.0.0.1", () => console.log(`Open http://127.0.0.1:${port} and press the button`));
