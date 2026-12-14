import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { readState } from "../recorder/humanDataset.js";
import { startHumanRecorder } from "../recorder/humanServer.js";
import type { HumanRecorder } from "../recorder/humanServer.js";
import { wavFile } from "../recorder/wav.js";

const directory = mkdtempSync(path.join(tmpdir(), "human-recorder-"));
let recorder: HumanRecorder;
let browser: Browser;

beforeAll(async () => {
  const samples = new Float32Array(48000 * 4).map((_, index) => 0.3 * Math.sin((2 * Math.PI * 440 * index) / 48000));
  const tone = path.join(mkdtempSync(path.join(tmpdir(), "fake-microphone-")), "tone.wav");
  writeFileSync(tone, wavFile(samples, 48000));
  recorder = await startHumanRecorder({ port: 0, directory, token: "browser-test" });
  browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${tone}`] });
});

afterAll(async () => {
  await browser?.close();
  await recorder?.close();
});

it("records a phrase after consent and stores it with its duration", async () => {
  const page = await browser.newPage();
  await page.goto(recorder.url);
  await page.getByLabel("Your alias").fill("ana");
  await page.getByText("fr", { exact: true }).click();
  expect(await page.getByRole("radio", { name: "fr" }).isChecked()).toBe(true);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Start" }).click();
  await expect.poll(() => page.locator("#status").textContent()).toContain("The dataset still needs: en, ru, de, fr, es, ja");
  expect(await page.locator("li").count()).toBe(10);
  const first = page.locator("li").first();
  await first.getByRole("button", { name: "Record" }).click();
  await expect.poll(() => page.locator("li").nth(1).getByRole("button").isDisabled()).toBe(true);
  await page.waitForTimeout(1500);
  await first.getByRole("button", { name: "Stop" }).click();
  await expect.poll(() => first.locator(".meta").textContent()).toMatch(/Saved, 1\.\d+ s, webm\./);
  await expect.poll(() => page.locator("#status").textContent()).toContain("The dataset still needs: en, ru, de, es, ja");
  expect(readState(directory).recordings).toMatchObject([{ clipID: "fr-1-ana.webm", speaker: "ana", container: "webm" }]);
  expect(await first.getByRole("button").textContent()).toBe("Record again");
});
