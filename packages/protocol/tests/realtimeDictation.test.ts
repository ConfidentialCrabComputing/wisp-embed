import { describe, expect, it } from "vitest";
import { capabilitiesSchema } from "../src/capabilities.js";
import { dictationPath } from "../src/dictation.js";
import { realtimeChunkPath, realtimeDictationPath, realtimeEventSchema, realtimeEventsPath, realtimeLanguageOf, realtimeLanguages, realtimeStartSchema, realtimeStopPath } from "../src/realtimeDictation.js";

const baseCapabilities = { maxMessageBytes: 16384, images: { readable: false, mediaTypes: [], maxImageBytes: 0, maxImagesPerMessage: 0 }, dictation: true };

describe("realtime dictation in the protocol", () => {
  it("names the measured languages as primary subtags that the capabilities schema keeps", () => {
    expect(realtimeLanguages).toEqual(["en", "ru", "de", "fr", "es", "ja"]);
    expect(capabilitiesSchema.parse({ ...baseCapabilities, realtimeDictation: true, realtimeLanguages }).realtimeLanguages).toEqual(realtimeLanguages);
  });

  it("reads a language tag as its lower-case primary subtag, with _ read as -", () => {
    expect(realtimeLanguageOf("fr-FR")).toBe("fr");
    expect(realtimeLanguageOf("fr_FR")).toBe("fr");
    expect(realtimeLanguageOf("FR")).toBe("fr");
    expect(realtimeLanguageOf("de-CH")).toBe("de");
    expect(realtimeLanguageOf("yue-Hant-HK")).toBe("yue");
    for (const malformed of ["", "f", "fren", "1a", "-fr", "fr ", "é"]) {
      expect(realtimeLanguageOf(malformed), malformed).toBeUndefined();
    }
  });

  it("keeps every well-formed realtime language of the capabilities, even an unknown one, and reads a missing switch as absent", () => {
    const parsed = capabilitiesSchema.parse({ ...baseCapabilities, realtimeDictation: true, realtimeLanguages: ["en", "xyz", "EN", "e", "fr-FR", "ja"] });
    expect(parsed.realtimeDictation).toBe(true);
    expect(parsed.realtimeLanguages).toEqual(["en", "xyz", "ja"]);
    const old = capabilitiesSchema.parse(baseCapabilities);
    expect(old.realtimeDictation).toBeUndefined();
    expect(old.realtimeLanguages).toBeUndefined();
  });

  it("takes a room of 2 KiB up to the message cap at start", () => {
    expect(realtimeStartSchema.safeParse({ language: "fr", roomBytes: 2048 }).success).toBe(true);
    expect(realtimeStartSchema.safeParse({ language: "fr", roomBytes: 16384 }).success).toBe(true);
    expect(realtimeStartSchema.safeParse({ language: "fr", roomBytes: 2047 }).success).toBe(false);
    expect(realtimeStartSchema.safeParse({ language: "fr", roomBytes: 16385 }).success).toBe(false);
    expect(realtimeStartSchema.safeParse({ language: "fr", roomBytes: 4096, extra: 1 }).success).toBe(false);
  });

  it("gives every event an ID", () => {
    expect(realtimeEventSchema.safeParse({ type: "partial", eventID: 1, offset: 0, text: "Bon" }).success).toBe(true);
    expect(realtimeEventSchema.safeParse({ type: "commit", eventID: 4 }).success).toBe(true);
    expect(realtimeEventSchema.safeParse({ type: "idle" }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ type: "failed", eventID: 2, reason: "noChunk" }).success).toBe(true);
  });

  it("builds the paths under the dictation and its acceptance", () => {
    const base = "/v1/assistants/a%2Fb/realtime-dictations/d";
    expect(realtimeDictationPath("a/b", "d")).toBe(base);
    expect(realtimeChunkPath("a/b", "d", "x", 7)).toBe(`${base}/acceptances/x/chunks/7`);
    expect(realtimeStopPath("a/b", "d", "x")).toBe(`${base}/acceptances/x/stop`);
    expect(realtimeEventsPath("a/b", "d", "x", 3)).toBe(`${base}/acceptances/x/events?after=3`);
    expect(dictationPath("a", "d/1")).toBe("/v1/assistants/a/dictations?replaces=d%2F1");
  });
});
