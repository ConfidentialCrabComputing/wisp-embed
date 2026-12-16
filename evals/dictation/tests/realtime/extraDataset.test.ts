import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadExtraManifest } from "../../src/realtime/extraDataset.js";

function clip(clipID: string) {
  return { clipID, language: "pl", file: `${clipID}.wav`, durationSeconds: 2.5, reference: "Ile zwróciliśmy?", voice: "laura", tags: [], provenance: { kind: "synthetic-tts", tool: "ElevenLabs", consent: "not applicable" } };
}

function directoryWith(clips: ReturnType<typeof clip>[], files: string[]): string {
  const directory = mkdtempSync(path.join(tmpdir(), "voices-"));
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify({ version: 1, clips }));
  for (const file of files) {
    writeFileSync(path.join(directory, file), "RIFF");
  }
  return directory;
}

describe("the out-of-coverage manifest", () => {
  it("loads clips whose audio is present", () => {
    expect(loadExtraManifest(directoryWith([clip("pl-1")], ["pl-1.wav"])).clips).toHaveLength(1);
  });

  it("refuses duplicate clip IDs and missing audio", () => {
    expect(() => loadExtraManifest(directoryWith([clip("pl-1"), clip("pl-1")], ["pl-1.wav"]))).toThrow("unique");
    expect(() => loadExtraManifest(directoryWith([clip("pl-1")], []))).toThrow("Missing audio files: pl-1.wav");
  });
});
