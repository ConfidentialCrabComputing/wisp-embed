import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isSynthetic, loadManifest } from "../src/dataset.js";
import { humanPhrases, missingParts, readState } from "../recorder/humanDataset.js";
import { startHumanRecorder } from "../recorder/humanServer.js";
import type { HumanRecorder } from "../recorder/humanServer.js";
import { completeState, humanDirectory, recordingOf } from "./helpers/humanDataset.js";

describe("the human dataset", () => {
  it("offers each base phrase once and one latency passage", () => {
    expect(humanPhrases).toHaveLength(61);
    expect(new Set(humanPhrases.map((phrase) => phrase.phraseID)).size).toBe(61);
    expect(humanPhrases.filter((phrase) => phrase.latency).map((phrase) => phrase.phraseID)).toEqual(["en-latency"]);
  });

  it("lists every language and both latency containers while nothing is recorded", () => {
    expect(missingParts({ consents: [], recordings: [] })).toEqual(["en", "ru", "de", "fr", "es", "ja", "latency webm (13 to 17 s)", "latency mp4 (13 to 17 s)"]);
  });

  it("writes a manifest that a run accepts once complete, with human provenance and the controls", () => {
    const { directory, missing } = humanDirectory();
    expect(missing).toEqual([]);
    const manifest = loadManifest(directory);
    expect(isSynthetic(manifest)).toBe(false);
    expect(manifest.latencyClipIDs).toEqual(["en-latency.webm", "en-latency.mp4"]);
    const fr = manifest.clips.find((clip) => clip.clipID === "fr-1-ana.webm");
    expect(fr).toMatchObject({ language: "fr", voice: "ana", codec: "opus", provenance: { kind: "human" } });
    expect(fr?.provenance.consent).toContain("ana on 2026-12-15T00:00:00.000Z: I agree");
    expect(manifest.clips.filter((clip) => clip.language === "none").map((clip) => clip.clipID)).toEqual(["silence.webm", "noise.mp4", "hum.webm"]);
  });

  it("removes the manifest when a latency passage falls outside 13 to 17 s", () => {
    const state = completeState();
    const short = { ...state, recordings: [...state.recordings.filter((recording) => recording.clipID !== "en-latency.mp4"), recordingOf("en-latency", "ana", "mp4", 11)] };
    const { directory, missing } = humanDirectory(short);
    expect(missing).toEqual(["latency mp4 (13 to 17 s)"]);
    expect(existsSync(path.join(directory, "manifest.json"))).toBe(false);
  });
});

describe("the human recorder", () => {
  let recorder: HumanRecorder | undefined;
  afterEach(async () => {
    await recorder?.close();
    recorder = undefined;
  });

  async function started() {
    const { directory } = humanDirectory({ consents: [], recordings: [] });
    recorder = await startHumanRecorder({ port: 0, directory, token: "launch" });
    const origin = new URL(recorder.url).origin;
    const post = (pathname: string, query: Record<string, string>, body: string | Buffer = "", headers: Record<string, string> = {}) =>
      fetch(`${origin}${pathname}?${new URLSearchParams(query)}`, { method: "POST", body, headers: { origin, "x-recorder-token": "launch", ...headers } });
    return { directory, origin, post };
  }

  it("serves the page only with the launch token", async () => {
    const { origin } = await started();
    expect((await fetch(`${origin}/`)).status).toBe(403);
    expect(await (await fetch(recorder?.url ?? "")).text()).toContain("Dictation: human recordings");
  });

  it("refuses a request without the token or from another origin", async () => {
    const { post } = await started();
    expect((await post("/consent", { speaker: "ana" }, "", { "x-recorder-token": "wrong" })).status).toBe(403);
    expect((await post("/consent", { speaker: "ana" }, "", { origin: "http://evil.test" })).status).toBe(403);
  });

  it("refuses a clip before consent, a bad alias and an unknown phrase", async () => {
    const { post } = await started();
    const clip = { phraseID: "fr-1", speaker: "ana", mimeType: "audio/webm;codecs=opus", seconds: "3", agent: "test" };
    expect((await post("/clips", clip, "audio")).status).toBe(403);
    expect((await post("/consent", { speaker: "Ana Real" })).status).toBe(400);
    expect((await post("/consent", { speaker: "ana" })).status).toBe(200);
    expect((await post("/clips", { ...clip, phraseID: "fr-99" }, "audio")).status).toBe(400);
    expect((await post("/clips", { ...clip, mimeType: "audio/ogg" }, "audio")).status).toBe(400);
  });

  it("stores a clip after consent, replaces it when recorded again, and refuses one over 10 MB", async () => {
    const { directory, post } = await started();
    await post("/consent", { speaker: "ana" });
    const clip = { phraseID: "fr-1", speaker: "ana", mimeType: "audio/webm;codecs=opus", seconds: "3", agent: "test" };
    const first = await post("/clips", clip, "first");
    expect(await first.json()).toMatchObject({ missing: ["en", "ru", "de", "es", "ja", "latency webm (13 to 17 s)", "latency mp4 (13 to 17 s)"] });
    await post("/clips", { ...clip, seconds: "4" }, "second");
    expect(readFileSync(path.join(directory, "clips", "fr-1-ana.webm"), "utf8")).toBe("second");
    expect(readState(directory).recordings).toMatchObject([{ clipID: "fr-1-ana.webm", durationSeconds: 4 }]);
    expect((await post("/clips", clip, Buffer.alloc(10 * 1024 * 1024 + 1))).status).toBe(413);
  });
});
