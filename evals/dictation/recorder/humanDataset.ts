import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { dataDirectory, loadManifest } from "../src/dataset.js";
import type { Clip, Manifest } from "../src/dataset.js";
import { languages } from "../src/normalization.js";
import type { Language } from "../src/normalization.js";
import { phraseSpecs } from "./phrases.js";

export const defaultHumanDirectory = path.join(os.homedir(), "Benchmarks", "wisp-embed-dictation", "human");

export const consentText =
  "I agree that my recordings of these phrases are stored on this computer, outside any repository, and sent to the Whisper and Voxtral transcription providers through Wisp for the Wisp Embed dictation evaluation. I can ask for their deletion at any time.";

export const latencyRange = { minSeconds: 13, maxSeconds: 17 };

export interface HumanPhrase {
  phraseID: string;
  language: Language;
  text: string;
  reference: string;
  tags: string[];
  latency: boolean;
}

export const humanPhrases: HumanPhrase[] = [
  ...new Map(
    phraseSpecs.map((spec): [string, HumanPhrase] => {
      const phraseID = spec.clipID.split("-").slice(0, 2).join("-");
      const latency = spec.tags.includes("latency");
      return [phraseID, { phraseID, language: spec.language, text: spec.text, reference: spec.reference, tags: spec.tags, latency }];
    }),
  ).values(),
];

const phraseByID = new Map(humanPhrases.map((phrase) => [phrase.phraseID, phrase]));

const containerSchema = z.enum(["webm", "mp4"]);

export const speakerSchema = z.string().regex(/^[a-z0-9]{2,20}$/);

const recordingSchema = z.strictObject({
  clipID: z.string(),
  phraseID: z.string(),
  speaker: speakerSchema,
  container: containerSchema,
  mimeType: z.string(),
  agent: z.string(),
  durationSeconds: z.number().positive(),
  recordedAt: z.string(),
});

const consentSchema = z.strictObject({ speaker: speakerSchema, text: z.string(), at: z.string() });

const stateSchema = z.strictObject({ consents: z.array(consentSchema), recordings: z.array(recordingSchema) });

export type Recording = z.infer<typeof recordingSchema>;
export type HumanState = z.infer<typeof stateSchema>;
export type Container = z.infer<typeof containerSchema>;

export function clipIDOf(phrase: HumanPhrase, speaker: string, container: Container): string {
  if (phrase.latency) {
    return `${phrase.phraseID}.${container}`;
  }
  return `${phrase.phraseID}-${speaker}.${container}`;
}

export function containerOf(mimeType: string): Container | undefined {
  if (mimeType.startsWith("audio/webm")) {
    return "webm";
  }
  if (mimeType.startsWith("audio/mp4")) {
    return "mp4";
  }
  return undefined;
}

export function readState(directory: string): HumanState {
  const file = path.join(directory, "recordings.json");
  if (!existsSync(file)) {
    return { consents: [], recordings: [] };
  }
  return stateSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

function latencyFits(recording: Recording): boolean {
  return recording.durationSeconds >= latencyRange.minSeconds && recording.durationSeconds <= latencyRange.maxSeconds;
}

/*
 * Lists what the dataset still lacks before a run accepts it: a language
 * without any recording, or a latency passage that is missing or outside
 * 13 to 17 seconds in one of the two containers.
 */
export function missingParts(state: HumanState): string[] {
  const spoken = new Set(state.recordings.filter((recording) => !phraseByID.get(recording.phraseID)?.latency).map((recording) => phraseByID.get(recording.phraseID)?.language));
  const missing: string[] = languages.filter((language) => !spoken.has(language));
  for (const container of containerSchema.options) {
    const latency = state.recordings.find((recording) => phraseByID.get(recording.phraseID)?.latency && recording.container === container);
    if (!latency || !latencyFits(latency)) {
      missing.push(`latency ${container} (${latencyRange.minSeconds} to ${latencyRange.maxSeconds} s)`);
    }
  }
  return missing;
}

function codecOf(mimeType: string, container: Container): string {
  const codec = /codecs=([^;]+)/.exec(mimeType)?.[1];
  if (codec) {
    return codec;
  }
  if (container === "webm") {
    return "opus";
  }
  return "mp4a.40.2";
}

export function humanManifest(state: HumanState): Manifest {
  const consents = new Map(state.consents.map((consent) => [consent.speaker, consent]));
  const controls = loadManifest(dataDirectory).clips.filter((clip) => clip.language === "none");
  const clips: Clip[] = state.recordings.flatMap((recording) => {
    const phrase = phraseByID.get(recording.phraseID);
    const consent = consents.get(recording.speaker);
    if (!phrase || !consent) {
      return [];
    }
    return [
      {
        clipID: recording.clipID,
        language: phrase.language,
        file: `clips/${recording.clipID}`,
        container: recording.container,
        codec: codecOf(recording.mimeType, recording.container),
        durationSeconds: recording.durationSeconds,
        reference: phrase.reference,
        voice: recording.speaker,
        tags: phrase.tags,
        provenance: { kind: "human", tool: `microphone through MediaRecorder in ${recording.agent}`, consent: `${consent.speaker} on ${consent.at}: ${consent.text}` },
      },
    ];
  });
  const latencyClipIDs = state.recordings.filter((recording) => phraseByID.get(recording.phraseID)?.latency).map((recording) => recording.clipID);
  return { version: 1, clips: [...clips, ...controls], latencyClipIDs };
}

export function copyControls(directory: string): void {
  mkdirSync(path.join(directory, "clips"), { recursive: true });
  for (const clip of loadManifest(dataDirectory).clips.filter((control) => control.language === "none")) {
    copyFileSync(path.join(dataDirectory, clip.file), path.join(directory, clip.file));
  }
}

export function writeState(directory: string, state: HumanState): string[] {
  writeFileSync(path.join(directory, "recordings.json"), JSON.stringify(stateSchema.parse(state), null, 2) + "\n");
  const missing = missingParts(state);
  const manifestFile = path.join(directory, "manifest.json");
  if (missing.length > 0) {
    rmSync(manifestFile, { force: true });
    return missing;
  }
  writeFileSync(manifestFile, JSON.stringify(humanManifest(state), null, 2) + "\n");
  loadManifest(directory);
  return missing;
}
