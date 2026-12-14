import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { main } from "../../src/realtime/cli.js";
import type { RealtimeContext } from "../../src/realtime/cli.js";
import { loadRealtimePreregistration } from "../../src/realtime/preregistration.js";
import { RealtimeError } from "../../src/realtime/protocol.js";
import { fakeConnection, fakeSocket, instantClock, verification } from "./helpers/fakeRealtime.js";
import { humanDirectory } from "../helpers/humanDataset.js";
import { realtimeRun, whisperRun } from "./helpers/runDirectories.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");

function context(overrides: Partial<RealtimeContext> = {}): RealtimeContext & { printed: string[] } {
  const printed: string[] = [];
  return {
    env: { TINFOIL_API_KEY: "key" },
    print: (text) => printed.push(text),
    packageRoot,
    clock: instantClock,
    runtime: { node: "v24.24.0", openssl: "3.5.10" },
    connect: async (_apiKey, _model, routerRepo) => {
      if (routerRepo.endsWith("-not-this-one")) {
        throw new RealtimeError("verification", "rejected");
      }
      return fakeConnection(() => fakeSocket("Create a payment link."));
    },
    verifyWithPin: async () => {
      throw new Error("attestation error");
    },
    decode: async () => Buffer.alloc(8000),
    dirty: () => false,
    printed,
    ...overrides,
  };
}

function out(): string {
  return path.join(mkdtempSync(path.join(tmpdir(), "realtime-cli-")), "result");
}

describe("the realtime CLI", () => {
  it("prints its usage for an unknown command", async () => {
    const cli = context();
    expect(await main(["nope"], cli)).toBe(2);
    expect(cli.printed[0]).toContain("realtime probe");
  });

  it("refuses an unsupported runtime before it reads the key, and asks for the key", async () => {
    const old = context({ runtime: { node: "v22.14.0", openssl: "3.0.15" } });
    expect(await main(["probe"], old)).toBe(2);
    expect(old.printed[0]).toContain("outside tinfoil's engines");
    const keyless = context({ env: {} });
    expect(await main(["probe"], keyless)).toBe(2);
    expect(keyless.printed[0]).toBe("Error: Set TINFOIL_API_KEY");
  });

  it("writes the probe report and refuses a bad label", async () => {
    const directory = out();
    const cli = context({ connect: async (_apiKey, _model, routerRepo) => {
      if (routerRepo.endsWith("-not-this-one")) {
        throw new RealtimeError("verification", "rejected");
      }
      return fakeConnection(() => fakeSocket("Create a payment link.", "idleClose"));
    } });
    expect(await main(["probe", "--label", "probe-test", "--out", directory], cli)).toBe(0);
    expect(JSON.parse(readFileSync(path.join(directory, "probe.json"), "utf8")).scenarios).toHaveLength(10);
    expect(readFileSync(path.join(directory, "probe.md"), "utf8")).toContain("# probe-test");
    expect(readdirSync(directory).sort()).toEqual(["probe.json", "probe.md"]);
    expect(await main(["probe", "--label", "../escape"], context())).toBe(2);
  });

  it("refuses an existing results directory before it opens any connection", async () => {
    let connected = 0;
    const counting = context({ connect: async () => {
      connected += 1;
      return fakeConnection(() => fakeSocket("x"));
    } });
    const existing = mkdtempSync(path.join(tmpdir(), "existing-"));
    expect(await main(["probe", "--out", existing], counting)).toBe(2);
    expect(await main(["run", "--out", existing], counting)).toBe(2);
    expect(counting.printed.every((line) => line.includes("already exists"))).toBe(true);
    expect(connected).toBe(0);
  });

  it("closes the connection when the results directory cannot be written", async () => {
    const connection = fakeConnection(() => fakeSocket("x"));
    const blocked = path.join(mkdtempSync(path.join(tmpdir(), "blocked-")), "file");
    writeFileSync(blocked, "");
    const cli = context({ connect: async () => connection });
    expect(await main(["run", "--out", path.join(blocked, "result")], cli)).toBe(2);
    expect(connection.closed).toBe(true);
  });

  it("leaves no probe directory when the router cannot be reached", async () => {
    const directory = out();
    const cli = context({ connect: async () => {
      throw new RealtimeError("network", "getaddrinfo ENOTFOUND");
    } });
    expect(await main(["probe", "--out", directory], cli)).toBe(2);
    expect(existsSync(directory)).toBe(false);
  });

  it("tests the wrong pin on the default router host when verification names no host", async () => {
    const hosts: string[] = [];
    const cli = context({
      connect: async (_apiKey, _model, routerRepo) => {
        if (routerRepo.endsWith("-not-this-one")) {
          throw new RealtimeError("verification", "rejected");
        }
        return fakeConnection(() => fakeSocket("Create a payment link.", "idleClose"), { verification: { ...verification, host: "unknown" } });
      },
      verifyWithPin: async (host) => {
        hosts.push(host);
        throw new Error("attestation error");
      },
    });
    expect(await main(["probe", "--out", out()], cli)).toBe(0);
    expect(hosts).toEqual(["inference.tinfoil.sh"]);
  });

  it("refuses a run from uncommitted code", async () => {
    const cli = context({ dirty: () => true });
    expect(await main(["run"], cli)).toBe(2);
    expect(cli.printed[0]).toContain("Commit the harness first");
  });

  it("runs the base and out-of-coverage sets and writes the raw files and the summary", async () => {
    const directory = out();
    const cli = context();
    const voices = mkdtempSync(path.join(tmpdir(), "voices-"));
    writeFileSync(path.join(voices, "pl-1-laura.wav"), "RIFF");
    writeFileSync(path.join(voices, "manifest.json"), JSON.stringify({ version: 1, clips: [{ clipID: "pl-1-laura", language: "pl", file: "pl-1-laura.wav", durationSeconds: 2, reference: "Ile zwróciliśmy?", voice: "laura", tags: [], provenance: { kind: "synthetic-tts", tool: "ElevenLabs", consent: "n/a" } }] }));
    expect(await main(["run", "--label", "voxtral-test", "--extra", voices, "--out", directory], cli)).toBe(0);
    const manifest = JSON.parse(readFileSync(path.join(directory, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ model: "voxtral-mini-4b-realtime", reps: 3, latencyRuns: 10, latencyClips: 2, gitDirty: false, synthetic: true });
    expect(manifest.extraDatasetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(path.join(directory, "samples.jsonl"), "utf8").trim().split("\n")).toHaveLength(manifest.planned + 2);
    expect(readFileSync(path.join(directory, "summary.md"), "utf8")).toContain("correct ≤ 20.0%, garbage > 50.0%");
  });

  it("runs on a dataset from another directory", async () => {
    const { directory } = humanDirectory();
    const result = out();
    expect(await main(["run", "--data", directory, "--out", result], context())).toBe(0);
    expect(JSON.parse(readFileSync(path.join(result, "manifest.json"), "utf8"))).toMatchObject({ synthetic: false });
    expect(readFileSync(path.join(result, "samples.jsonl"), "utf8")).toContain("ja-1-ana.webm");
  });

  it("prints session errors as they happen", async () => {
    const directory = out();
    const cli = context({ connect: async () => fakeConnection(() => fakeSocket("x", "closeEarly")) });
    expect(await main(["run", "--label", "voxtral-failing", "--out", directory], cli)).toBe(0);
    expect(cli.printed[0]).toMatch(/^error upstreamClosed on /);
  });

  it("writes a verdict from two run directories", async () => {
    const { preregistration, hash } = loadRealtimePreregistration(path.join(packageRoot, "preregistration-realtime.json"));
    const directory = out();
    const cli = context();
    expect(await main(["verdict", realtimeRun(preregistration, hash), whisperRun(), "--out", directory], cli)).toBe(0);
    expect(readdirSync(directory).sort()).toEqual(["verdict.json", "verdict.md"]);
    expect(existsSync(path.join(directory, "verdict.json"))).toBe(true);
    expect(readFileSync(path.join(directory, "verdict.md"), "utf8")).toContain("proceed to an opt-in implementation");
    expect(await main(["verdict", "only-one"], context())).toBe(2);
  });
});
