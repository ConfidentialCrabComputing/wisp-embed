import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultVoicesDirectory, extraManifestSchema } from "../src/realtime/extraDataset.js";
import type { ExtraClip } from "../src/realtime/extraDataset.js";
import { changedClipIDs, extraModel, extraSampleRate, extraSpecs, synthesisTool } from "./extraPhrases.js";
import type { ExtraSpec } from "./extraPhrases.js";
import { wavHeaderBytes } from "./settings.js";
import { wavFile } from "./wav.js";

async function speech(spec: ExtraSpec, apiKey: string): Promise<Float32Array> {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${spec.voiceID}?output_format=pcm_${extraSampleRate}`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({ text: spec.text, model_id: extraModel, language_code: spec.language }),
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`ElevenLabs failed for ${spec.clipID}: HTTP ${response.status} ${await response.text()}`);
  }
  const pcm = Buffer.from(await response.arrayBuffer());
  return Float32Array.from({ length: pcm.length / 2 }, (_, index) => pcm.readInt16LE(index * 2) / 32768);
}

function clipOf(spec: ExtraSpec, file: string): ExtraClip {
  const bytes = readFileSync(file).length - wavHeaderBytes;
  return {
    clipID: spec.clipID,
    language: spec.language,
    file: path.basename(file),
    durationSeconds: Math.round((bytes / (extraSampleRate * 2)) * 100) / 100,
    reference: spec.reference,
    voice: spec.voice,
    voiceID: spec.voiceID,
    spokenText: spec.text,
    tags: spec.tags,
    provenance: { kind: "synthetic-tts", tool: synthesisTool(spec), consent: "not applicable: synthetic voice, no personal data" },
  };
}

async function main(): Promise<void> {
  const apiKey = process.env.ELEVENLABS_API_KEY ?? process.env.ELEVENLABS_API;
  if (!apiKey) {
    throw new Error("Set ELEVENLABS_API_KEY or ELEVENLABS_API");
  }
  const directory = process.env.DICTATION_VOICES_DIR ?? defaultVoicesDirectory;
  mkdirSync(directory, { recursive: true });
  const manifestFile = path.join(directory, "manifest.json");
  let kept: ExtraClip[] = [];
  if (existsSync(manifestFile)) {
    const previous = extraManifestSchema.parse(JSON.parse(readFileSync(manifestFile, "utf8")));
    kept = previous.clips.filter((clip) => existsSync(path.join(directory, clip.file)));
  }
  const changed = changedClipIDs(kept, extraSpecs);
  if (changed.length > 0) {
    throw new Error(`The phrases of ${changed.join(", ")} changed. Delete their WAV files to synthesize them again.`);
  }
  const recorded = new Map(kept.map((clip) => [clip.clipID, clip]));
  const unrecorded = extraSpecs.filter((spec) => !recorded.has(spec.clipID) && existsSync(path.join(directory, `${spec.clipID}.wav`)));
  if (unrecorded.length > 0) {
    throw new Error(`${unrecorded.map((spec) => spec.clipID).join(", ")} have no recorded recipe. Delete their WAV files to synthesize them again.`);
  }
  const clips: ExtraClip[] = [];
  for (const spec of extraSpecs) {
    const file = path.join(directory, `${spec.clipID}.wav`);
    if (!existsSync(file)) {
      writeFileSync(file, wavFile(await speech(spec, apiKey), extraSampleRate));
    }
    clips.push(clipOf(spec, file));
    const pending = kept.filter((clip) => extraSpecs.some((current) => current.clipID === clip.clipID) && !clips.some((done) => done.clipID === clip.clipID));
    writeFileSync(manifestFile, JSON.stringify(extraManifestSchema.parse({ version: 1, clips: [...clips, ...pending] }), null, 2) + "\n");
  }
  console.log(`Synthesized ${clips.length} clips into ${directory}`);
}

await main();
