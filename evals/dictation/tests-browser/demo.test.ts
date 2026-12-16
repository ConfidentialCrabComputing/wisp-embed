import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startDemoServer } from "../realtime-demo/server.js";
import type { DemoServer } from "../realtime-demo/server.js";
import { wavFile } from "../recorder/wav.js";
import { classifyTinfoilError } from "../src/realtime/tinfoil.js";
import { fakeConnection, fakeSocket } from "../tests/realtime/helpers/fakeRealtime.js";

function tone(seconds: number): string {
  const samples = new Float32Array(48000 * seconds);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = 0.3 * Math.sin((2 * Math.PI * 440 * index) / 48000);
  }
  const file = path.join(mkdtempSync(path.join(tmpdir(), "fake-microphone-")), "tone.wav");
  writeFileSync(file, wavFile(samples, 48000));
  return file;
}

const connection = fakeConnection(() => fakeSocket("Create a payment link for Northwind Bakery."));
let demo: DemoServer;
let browser: Browser;

beforeAll(async () => {
  demo = await startDemoServer({ port: 0, token: "browser-test", model: "voxtral", connection, classifyError: classifyTinfoilError, now: () => performance.now(), sessionMarginMs: 5000, maxSessionSeconds: 120 });
  browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${process.env.DEMO_AUDIO_FILE ?? tone(4)}`] });
});

afterAll(async () => {
  await browser?.close();
  await demo?.close();
});

it("stops the microphone and says so when the connection is lost", async () => {
  const lost = await startDemoServer({ port: 0, token: "browser-test", model: "voxtral", connection: fakeConnection(() => fakeSocket("never")), classifyError: classifyTinfoilError, now: () => performance.now(), sessionMarginMs: 5000, maxSessionSeconds: 120 });
  const page = await browser.newPage();
  await page.goto(lost.url);
  await page.getByRole("button", { name: "Start dictating" }).click();
  await expect.poll(() => page.locator("#status").textContent()).toContain("Listening");
  await lost.close();
  await expect.poll(() => page.locator("#status").textContent(), { timeout: 10000 }).toBe("The connection closed before the final text.");
  expect(await page.getByRole("button").getAttribute("aria-pressed")).toBe("false");
});

it("stops the microphone when the server ends the session at its limit", async () => {
  const ending = await startDemoServer({ port: 0, token: "browser-test", model: "voxtral", connection: fakeConnection(() => fakeSocket("Stopped by the server.")), classifyError: classifyTinfoilError, now: () => performance.now(), sessionMarginMs: 5000, maxSessionSeconds: 1 });
  try {
    const page = await browser.newPage();
    await page.goto(ending.url);
    await page.getByRole("button", { name: "Start dictating" }).click();
    await expect.poll(() => page.locator("#text").textContent(), { timeout: 10000 }).toBe("Stopped by the server.");
    await expect.poll(() => page.getByRole("button").getAttribute("aria-pressed")).toBe("false");
    expect(await page.getByRole("button").textContent()).toBe("Start dictating");
  } finally {
    await ending.close();
  }
});

describe("the realtime demo page", () => {
  it("streams the microphone as 16 kHz PCM16 chunks and shows the final text", async () => {
    const page = await browser.newPage();
    const failures: string[] = [];
    page.on("pageerror", (error) => failures.push(error.message));
    await page.goto(demo.url);
    await expect.poll(() => page.getByRole("note").textContent()).toContain("bypasses wisp-proxy");
    await page.getByRole("button", { name: "Start dictating" }).click();
    await expect.poll(() => page.locator("#status").textContent()).toContain("Listening at 16000 Hz");
    await page.waitForTimeout(1500);
    expect(await page.evaluate("(() => { const button = document.querySelector('button'); button.click(); return button.disabled; })()")).toBe(true);
    await expect.poll(() => page.locator("#text").textContent()).toBe("Create a payment link for Northwind Bakery.");
    await expect.poll(() => page.getByRole("button").isEnabled()).toBe(true);
    await expect.poll(() => page.locator("#status").textContent()).toContain("Final text");
    if (process.env.DEMO_SCREENSHOT) {
      await page.screenshot({ path: process.env.DEMO_SCREENSHOT, fullPage: true });
    }
    const appended = connection.sockets[0]?.sent.filter((event) => event.type === "input_audio_buffer.append").map((event) => Buffer.from(event.audio ?? "", "base64")) ?? [];
    expect(appended.length).toBeGreaterThanOrEqual(4);
    expect(appended.slice(0, -1).every((chunk) => chunk.length === 8000)).toBe(true);
    expect(appended.some((chunk) => chunk.some((byte) => byte !== 0))).toBe(true);
    expect(connection.sockets[0]?.sent.at(-1)).toMatchObject({ type: "input_audio_buffer.commit", final: true });
    expect(failures).toEqual([]);
  });
});
