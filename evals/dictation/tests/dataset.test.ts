import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataDirectory, datasetHash, isSynthetic, loadManifest } from "../src/dataset.js";
import type { Clip, Manifest } from "../src/dataset.js";

function clip(clipID: string, overrides: Partial<Clip> = {}): Clip {
  return {
    clipID,
    language: "en",
    file: `clips/${clipID}.webm`,
    container: "webm",
    codec: "opus",
    durationSeconds: 2,
    reference: "hello",
    voice: "speaker-1",
    tags: [],
    provenance: { kind: "human", tool: "Chrome MediaRecorder", consent: "signed form 2026-11" },
    ...overrides,
  };
}

const otherLanguages = ["ru", "de", "fr", "es", "ja"] as const;
const speechFiles = ["a.webm", ...otherLanguages.map((language) => `${language}.webm`)];

function fixture(manifest: unknown, files: string[] = [...speechFiles, "b.webm", "c.mp4"]): string {
  const directory = mkdtempSync(path.join(tmpdir(), "dictation-dataset-"));
  mkdirSync(path.join(directory, "clips"));
  for (const name of files) {
    writeFileSync(path.join(directory, "clips", name), `audio ${name}`);
  }
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest));
  return directory;
}

const latencyWebm = clip("b", { durationSeconds: 15 });
const latencyMp4 = clip("c", { durationSeconds: 15, container: "mp4", file: "clips/c.mp4", codec: "mp4a.40.2" });
const others = otherLanguages.map((language) => clip(language, { language }));
const valid: Manifest = { version: 1, clips: [clip("a"), ...others, latencyWebm, latencyMp4], latencyClipIDs: ["b", "c"] };

describe("loadManifest", () => {
  it("loads the committed starter set", () => {
    const manifest = loadManifest();
    const languages = new Set(manifest.clips.map((entry) => entry.language));
    expect([...languages].sort()).toEqual(["de", "en", "es", "fr", "ja", "none", "ru"]);
    expect(new Set(manifest.clips.map((entry) => entry.container))).toEqual(new Set(["webm", "mp4"]));
    expect(manifest.latencyClipIDs).toEqual(["en-latency.webm", "en-latency.mp4"]);
    expect(manifest.clips.filter((entry) => entry.tags.includes("hallucination")).every((entry) => entry.reference === "")).toBe(true);
    expect(isSynthetic(manifest)).toBe(true);
    expect(dataDirectory).toMatch(/evals\/dictation\/data$/);
  });

  it("accepts a valid human manifest, even with generated silence controls", () => {
    const manifest = loadManifest(fixture(valid));
    expect(isSynthetic(manifest)).toBe(false);
    const control = clip("d", { language: "none", reference: "", provenance: { kind: "synthetic-tts", tool: "generated silence", consent: "not applicable" } });
    expect(isSynthetic({ ...valid, clips: [...valid.clips, control] })).toBe(false);
    expect(isSynthetic({ ...valid, clips: [...valid.clips, { ...control, language: "en", reference: "hi" }] })).toBe(true);
  });

  it("rejects duplicate IDs, unknown latency clips, missing files and bad shapes", () => {
    expect(() => loadManifest(fixture({ ...valid, clips: [...valid.clips, clip("a")] }))).toThrow(/unique/);
    expect(() => loadManifest(fixture({ ...valid, latencyClipIDs: ["x"] }))).toThrow(/Unknown latency clips: x/);
    expect(() => loadManifest(fixture(valid, [...speechFiles, "c.mp4"]))).toThrow(/Missing audio files: clips\/b.webm/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a"), latencyWebm, latencyMp4] }))).toThrow(/missing: ru, de, fr, es, ja/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { file: "../a.webm" })] }))).toThrow();
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { language: "it" as Clip["language"] })] }))).toThrow();
  });

  it("only lets language-none controls have an empty reference", () => {
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { reference: "" }), latencyWebm, latencyMp4] }))).toThrow(/controls.*: a/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { language: "none" }), latencyWebm, latencyMp4] }))).toThrow(/controls.*: a/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { reference: "{hello|}" }), latencyWebm, latencyMp4] }))).toThrow(/controls.*: a/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { reference: " ... " }), latencyWebm, latencyMp4] }))).toThrow(/controls.*: a/);
  });

  it("needs the file extension to match the container", () => {
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a", { container: "mp4" }), latencyWebm, latencyMp4] }))).toThrow(/extension must match.*: a/);
  });

  it("needs one ~15-second latency clip in each container", () => {
    expect(() => loadManifest(fixture({ ...valid, latencyClipIDs: ["b"] }))).toThrow(/Latency needs/);
    expect(() => loadManifest(fixture({ ...valid, latencyClipIDs: ["b", "c", "b"] }))).toThrow(/Latency needs/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a"), clip("b", { durationSeconds: 4 }), latencyMp4] }))).toThrow(/Latency needs/);
    expect(() => loadManifest(fixture({ ...valid, clips: [clip("a"), latencyWebm, { ...latencyMp4, container: "webm", file: "clips/c.webm" }] }, ["a.webm", "b.webm", "c.webm"]))).toThrow(/Latency needs/);
  });
});

describe("datasetHash", () => {
  it("changes with the audio bytes and the manifest", () => {
    const first = fixture(valid);
    const second = fixture(valid);
    expect(datasetHash(valid, first)).toBe(datasetHash(valid, second));
    writeFileSync(path.join(second, "clips", "a.webm"), "different audio");
    expect(datasetHash(valid, first)).not.toBe(datasetHash(valid, second));
    expect(datasetHash({ ...valid, version: 2 }, first)).not.toBe(datasetHash(valid, first));
  });
});
