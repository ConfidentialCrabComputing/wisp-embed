import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startFakeProxy } from "../../../packages/service/tests/helpers/fakeProxy.js";
import type { FakeProxy } from "../../../packages/service/tests/helpers/fakeProxy.js";
import { main } from "../src/release/stack/stackCli.js";
import type { StackContext } from "../src/release/stack/stackCli.js";
import { openStack } from "../src/release/stack/stackRun.js";
import { pcmBytesPerSecond } from "../src/realtime/pcm.js";

let fake: FakeProxy;

beforeAll(async () => {
  fake = await startFakeProxy();
});

afterAll(async () => {
  await fake.close();
});

function tone(seconds: number): Buffer {
  const samples = (seconds * pcmBytesPerSecond) / 2;
  const pcm = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * 440 * index) / 16_000)), index * 2);
  }
  return pcm;
}

const clerkOrganizationID = `org_releasestack${Date.now()}`;

function context(): StackContext & { printed: string[] } {
  const printed: string[] = [];
  return {
    env: { PROXY_URL: fake.url, PROXY_SERVICE_CREDENTIAL: "service-credential-for-tests", CLERK_ORGANIZATION_ID: clerkOrganizationID },
    print: (text) => printed.push(text),
    packageRoot: path.join(import.meta.dirname, ".."),
    resultsRoot: mkdtempSync(path.join(tmpdir(), "release-stack-")),
    runtime: { node: process.version, openssl: process.versions.openssl },
    dirty: () => false,
    decode: async () => tone(2),
    open: openStack,
    sleep: async () => undefined,
    printed,
  };
}

function summary(cli: StackContext, label: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(cli.resultsRoot, label, "summary.json"), "utf8")) as Record<string, unknown>;
}

describe("the full-stack measures, against the service's fake wisp-proxy", () => {
  it("runs a realtime dictation through Chromium, the SDK and the service", async () => {
    const cli = context();
    expect(await main(["smoke", "--label", "smoke"], cli), cli.printed.join("\n")).toBe(0);
    expect(summary(cli, "smoke")).toMatchObject({ times: { fellBack: false, resultKind: "text", confirmed: true, putSentAt: expect.any(Number), putToAcceptMs: expect.any(Number) } });
    expect(fake.realtime.calls.length).toBeGreaterThan(0);
    expect(fake.realtime.calls.map((call) => call.headers["x-wisp-org"])).toEqual(fake.realtime.calls.map(() => clerkOrganizationID));
  }, 120_000);

  it("measures starts, one per new page, and a short long run", async () => {
    const cli = context();
    expect(await main(["cold", "--label", "cold", "--starts", "2"], cli), cli.printed.join("\n")).toBe(0);
    expect(summary(cli, "cold")).toMatchObject({ starts: 2, fallbacks: 0 });
    expect(await main(["long-stack", "--label", "long", "--minutes", "0.15"], cli), cli.printed.join("\n")).toBe(0);
    expect(summary(cli, "long")).toMatchObject({ stoppedByEndUser: true, times: { resultKind: "text" } });
  }, 240_000);
});
