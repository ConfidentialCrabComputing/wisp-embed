import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dataDirectory, loadManifest } from "../../src/dataset.js";
import { clipIDOf, consentText, copyControls, humanPhrases, writeState } from "../../recorder/humanDataset.js";
import type { Container, HumanState, Recording } from "../../recorder/humanDataset.js";

const base = loadManifest();

export function recordingOf(phraseID: string, speaker: string, container: Container, durationSeconds = 3): Recording {
  const phrase = humanPhrases.find((candidate) => candidate.phraseID === phraseID);
  if (!phrase) {
    throw new Error(`Unknown phrase ${phraseID}`);
  }
  let mimeType = "audio/mp4";
  if (container === "webm") {
    mimeType = "audio/webm;codecs=opus";
  }
  return { clipID: clipIDOf(phrase, speaker, container), phraseID, speaker, container, mimeType, agent: "test browser", durationSeconds, recordedAt: "2026-12-15T00:00:00.000Z" };
}

export function completeState(): HumanState {
  const recordings = [
    ...["en", "ru", "de", "fr", "es", "ja"].map((language) => recordingOf(`${language}-1`, "ana", "webm")),
    recordingOf("en-latency", "ana", "webm", 15),
    recordingOf("en-latency", "ana", "mp4", 15),
  ];
  return { consents: [{ speaker: "ana", text: consentText, at: "2026-12-15T00:00:00.000Z" }], recordings };
}

export function humanDirectory(state: HumanState = completeState()): { directory: string; missing: string[] } {
  const directory = mkdtempSync(path.join(tmpdir(), "human-dataset-"));
  copyControls(directory);
  for (const recording of state.recordings) {
    const source = base.clips.find((clip) => clip.container === recording.container && clip.language !== "none");
    copyFileSync(path.join(dataDirectory, source?.file ?? ""), path.join(directory, "clips", recording.clipID));
  }
  return { directory, missing: writeState(directory, state) };
}
