import { describe, expect, it } from "vitest";
import { changedClipIDs, extraLanguages, extraSpecs, synthesisTool } from "../../recorder/extraPhrases.js";
import { wavFile } from "../../recorder/wav.js";
import { referenceVariants } from "../../src/normalization.js";

describe("the out-of-coverage phrases", () => {
  it("speak ten phrases per language, each with two voices, under unique clip IDs", () => {
    for (const language of extraLanguages) {
      const specs = extraSpecs.filter((spec) => spec.language === language);
      expect(specs).toHaveLength(20);
      expect(new Set(specs.map((spec) => spec.text)).size).toBe(10);
      for (const text of new Set(specs.map((spec) => spec.text))) {
        expect(new Set(specs.filter((spec) => spec.text === text).map((spec) => spec.voice)).size).toBe(2);
      }
    }
    expect(new Set(extraSpecs.map((spec) => spec.clipID)).size).toBe(extraSpecs.length);
  });

  it("speak plain text and accept at least one non-empty reference", () => {
    for (const spec of extraSpecs) {
      expect(spec.text).not.toMatch(/[{}|]/);
      expect(referenceVariants(spec.reference).every((variant) => variant.trim().length > 0)).toBe(true);
    }
  });
});

describe("a new synthesis", () => {
  it("names the kept clips whose reference, model, voice or spoken text changed", () => {
    const [first, second, third, fourth, fifth] = extraSpecs;
    if (!first || !second || !third || !fourth || !fifth) {
      throw new Error("expected five specs");
    }
    const kept = (spec: typeof first) => ({ clipID: spec.clipID, reference: spec.reference, provenance: { tool: synthesisTool(spec) } });
    expect(
      changedClipIDs(
        [
          { ...kept(first), reference: "old phrase" },
          kept(second),
          { ...kept(third), provenance: { tool: "ElevenLabs eleven_multilingual_v2 voice laura, PCM16 mono 16000 Hz" } },
          { ...kept(fourth), voiceID: "another" },
          { ...kept(fifth), spokenText: "old words", voiceID: fifth.voiceID },
          { clipID: "gone", reference: "x", provenance: { tool: "x" } },
        ],
        extraSpecs,
      ),
    ).toEqual([first.clipID, third.clipID, fourth.clipID, fifth.clipID]);
  });
});

describe("the WAV writer", () => {
  it("writes a mono 16-bit PCM header and clamps samples", () => {
    const wav = wavFile(new Float32Array([0, 1, -1, 2]), 16000);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt32LE(28)).toBe(32000);
    expect(wav.readUInt32LE(40)).toBe(8);
    expect([0, 1, 2, 3].map((index) => wav.readInt16LE(44 + index * 2))).toEqual([0, 32767, -32767, 32767]);
  });
});
