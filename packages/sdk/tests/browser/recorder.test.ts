import { describe, expect, it } from "vitest";
import { recordingFormat, requestMicrophone, startRecording } from "../../src/recorder.js";

describe("the recorder in a real browser", () => {
  it("records a clip from a fake microphone with a level above zero, and stops its tracks", async () => {
    const format = recordingFormat();
    expect(format?.mediaType).toBe("audio/webm");
    const stream = await requestMicrophone();
    const recording = startRecording(stream, format ?? { mimeType: "audio/webm", mediaType: "audio/webm" });
    const levels: number[] = [];
    for (let sample = 0; sample < 12; sample += 1) {
      await new Promise((resolve) => setTimeout(resolve, 66));
      levels.push(recording.level());
    }
    recording.stop();
    const clip = await recording.stopped;
    const header = new Uint8Array(await clip.blob.slice(0, 4).arrayBuffer());
    expect([...header]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(clip.durationMs).toBeGreaterThan(600);
    expect(Math.max(...levels)).toBeGreaterThan(0);
    expect(stream.getTracks().every((track) => track.readyState === "ended")).toBe(true);
  });
});
