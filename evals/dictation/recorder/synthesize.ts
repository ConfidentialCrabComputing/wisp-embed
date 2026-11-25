import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generatedSpecs, phraseSpecs } from "./phrases.js";
import type { GeneratedSpec, PhraseSpec } from "./phrases.js";
import { sampleRate, wavDirectory, wavHeaderBytes } from "./settings.js";

const generatedSeconds = 5;

function wavFile(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, index) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, sample)) * 32767), index * 2));
  const header = Buffer.alloc(wavHeaderBytes);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function generatedSamples(spec: GeneratedSpec): Float32Array {
  const samples = new Float32Array(sampleRate * generatedSeconds);
  let seed = 7;
  for (let index = 0; index < samples.length; index += 1) {
    if (spec.kind === "noise") {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      samples[index] = (seed / 2147483648 - 0.5) * 0.06;
    }
    if (spec.kind === "hum") {
      samples[index] = Math.sin((2 * Math.PI * 50 * index) / sampleRate) * 0.08;
    }
  }
  return samples;
}

async function speech(spec: PhraseSpec, apiKey: string): Promise<Float32Array> {
  const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${spec.voiceID}?output_format=pcm_${sampleRate}`, {
    method: "POST",
    headers: { "xi-api-key": apiKey, "content-type": "application/json" },
    body: JSON.stringify({ text: spec.text, model_id: "eleven_multilingual_v2" }),
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`ElevenLabs failed for ${spec.clipID}: HTTP ${response.status} ${await response.text()}`);
  }
  const pcm = Buffer.from(await response.arrayBuffer());
  return Float32Array.from({ length: pcm.length / 2 }, (_, index) => pcm.readInt16LE(index * 2) / 32768);
}

async function main(): Promise<void> {
  const apiKey = process.env.ELEVENLABS_API_KEY;
  if (!apiKey) {
    throw new Error("Set ELEVENLABS_API_KEY");
  }
  mkdirSync(wavDirectory, { recursive: true });
  for (const spec of phraseSpecs) {
    const file = path.join(wavDirectory, `${spec.clipID}.wav`);
    if (!existsSync(file)) {
      writeFileSync(file, wavFile(await speech(spec, apiKey)));
    }
  }
  for (const spec of generatedSpecs) {
    writeFileSync(path.join(wavDirectory, `${spec.clipID}.wav`), wavFile(generatedSamples(spec)));
  }
  console.log(`Synthesized ${phraseSpecs.length + generatedSpecs.length} clips into ${wavDirectory}`);
}

await main();
