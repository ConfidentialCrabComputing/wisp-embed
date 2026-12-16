import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";

export const defaultVoicesDirectory = path.join(homedir(), "Benchmarks", "wisp-embed-dictation", "voices", "out-of-coverage");

const extraClipSchema = z.strictObject({
  clipID: z.string().regex(/^[\w.-]+$/),
  language: z.string().regex(/^[a-z]{2}$/),
  file: z.string().regex(/^[\w.-]+\.wav$/),
  durationSeconds: z.number().positive(),
  reference: z.string().min(1),
  voice: z.string().min(1),
  voiceID: z.string().min(1).optional(),
  spokenText: z.string().min(1).optional(),
  tags: z.array(z.string()),
  provenance: z.strictObject({ kind: z.literal("synthetic-tts"), tool: z.string().min(1), consent: z.string().min(1) }),
});

export const extraManifestSchema = z.strictObject({
  version: z.literal(1),
  clips: z.array(extraClipSchema).min(1),
});

export type ExtraClip = z.infer<typeof extraClipSchema>;
export type ExtraManifest = z.infer<typeof extraManifestSchema>;

export function loadExtraManifest(directory: string): ExtraManifest {
  const manifest = extraManifestSchema.parse(JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")));
  if (new Set(manifest.clips.map((clip) => clip.clipID)).size !== manifest.clips.length) {
    throw new Error("Clip IDs must be unique");
  }
  const absent = manifest.clips.filter((clip) => !existsSync(path.join(directory, clip.file)));
  if (absent.length > 0) {
    throw new Error(`Missing audio files: ${absent.map((clip) => clip.file).join(", ")}`);
  }
  return manifest;
}
