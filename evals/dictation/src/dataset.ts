import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { languages, normalize, referenceVariants, units } from "./normalization.js";

export const dataDirectory = path.join(import.meta.dirname, "..", "data");

const clipSchema = z.strictObject({
  clipID: z.string().regex(/^[\w.-]+$/),
  language: z.enum([...languages, "none"]),
  file: z.string().regex(/^clips\/[\w.-]+\.(webm|mp4)$/),
  container: z.enum(["webm", "mp4"]),
  codec: z.string().min(1),
  durationSeconds: z.number().positive(),
  reference: z.string(),
  voice: z.string().min(1),
  tags: z.array(z.string()),
  provenance: z.strictObject({ kind: z.enum(["synthetic-tts", "human"]), tool: z.string(), consent: z.string().min(1) }),
});

const manifestSchema = z.strictObject({
  version: z.number().int().positive(),
  clips: z.array(clipSchema).min(1),
  latencyClipIDs: z.array(z.string()).min(1),
});

export type Clip = z.infer<typeof clipSchema>;
export type Manifest = z.infer<typeof manifestSchema>;

export function loadManifest(directory: string = dataDirectory): Manifest {
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8")));
  const clipIDs = new Set(manifest.clips.map((clip) => clip.clipID));
  if (clipIDs.size !== manifest.clips.length) {
    throw new Error("Clip IDs must be unique");
  }
  const missing = manifest.latencyClipIDs.filter((clipID) => !clipIDs.has(clipID));
  if (missing.length > 0) {
    throw new Error(`Unknown latency clips: ${missing.join(", ")}`);
  }
  const mismatched = manifest.clips.filter((clip) => !clip.file.endsWith(`.${clip.container}`));
  if (mismatched.length > 0) {
    throw new Error(`File extension must match the container: ${mismatched.map((clip) => clip.clipID).join(", ")}`);
  }
  const controls = manifest.clips.filter((clip) => {
    const emptyVariant = referenceVariants(clip.reference).some((variant) => units(normalize(variant, clip.language), clip.language).length === 0);
    return (clip.language === "none") !== emptyVariant;
  });
  if (controls.length > 0) {
    throw new Error(`Only silence or noise controls (language "none") may have an empty reference or alternative: ${controls.map((clip) => clip.clipID).join(", ")}`);
  }
  const latencyClips = manifest.clips.filter((clip) => manifest.latencyClipIDs.includes(clip.clipID));
  const latencyContainers = new Set(latencyClips.map((clip) => clip.container));
  if (new Set(manifest.latencyClipIDs).size !== manifest.latencyClipIDs.length || latencyContainers.size !== 2 || latencyClips.length !== 2 || latencyClips.some((clip) => clip.durationSeconds < 13 || clip.durationSeconds > 17)) {
    throw new Error("Latency needs exactly one ~15-second clip (13 to 17 s) in each of webm and mp4");
  }
  const missingLanguages = languages.filter((language) => !manifest.clips.some((clip) => clip.language === language));
  if (missingLanguages.length > 0) {
    throw new Error(`Every language needs clips, missing: ${missingLanguages.join(", ")}`);
  }
  const absent = manifest.clips.filter((clip) => !existsSync(path.join(directory, clip.file)));
  if (absent.length > 0) {
    throw new Error(`Missing audio files: ${absent.map((clip) => clip.file).join(", ")}`);
  }
  return manifest;
}

export function datasetHash(manifest: Manifest, directory: string = dataDirectory): string {
  const hash = createHash("sha256").update(JSON.stringify(manifest));
  for (const clip of [...manifest.clips].sort((left, right) => left.clipID.localeCompare(right.clipID))) {
    hash.update(clip.file).update(readFileSync(path.join(directory, clip.file)));
  }
  return hash.digest("hex");
}

export function isSynthetic(manifest: Manifest): boolean {
  return manifest.clips.some((clip) => clip.language !== "none" && clip.provenance.kind === "synthetic-tts");
}
