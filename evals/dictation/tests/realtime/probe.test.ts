import { describe, expect, it } from "vitest";
import { runProbe } from "../../src/realtime/probe.js";
import type { ProbeDependencies } from "../../src/realtime/probe.js";
import { RealtimeError } from "../../src/realtime/protocol.js";
import { probeMarkdown } from "../../src/realtime/report.js";
import { fakeConnection, fakeSocket, instantClock } from "./helpers/fakeRealtime.js";
import type { Behaviour } from "./helpers/fakeRealtime.js";

const settings = { model: "voxtral", routerRepo: "tinfoilsh/confidential-model-router", chunkMs: 250, idleBoundMs: 30, timeoutMs: 200 };

function dependencies(behaviours: Behaviour[], overrides: Partial<ProbeDependencies> = {}): ProbeDependencies & { opened: () => number } {
  let opened = 0;
  return {
    connect: async (routerRepo) => {
      if (routerRepo !== settings.routerRepo) {
        throw new RealtimeError("verification", "verification check rejected the router");
      }
      return fakeConnection(() => {
        const behaviour = behaviours[opened] ?? "transcribe";
        opened += 1;
        return fakeSocket("Create a payment link.", behaviour);
      });
    },
    verifyWithWrongPin: async () => {
      throw new Error("attestation error: provenance");
    },
    classifyError: () => "verification",
    speech: Buffer.alloc(32000),
    clock: instantClock,
    opened: () => opened,
    ...overrides,
  };
}

describe("the connection probe", () => {
  it("runs every scenario in order and reports what each did", async () => {
    const probe = dependencies(["transcribe", "transcribe", "transcribe", "transcribe", "transcribe", "silent", "transcribe", "transcribe"]);
    const report = await runProbe(probe, settings);
    expect(report.scenarios.map((scenario) => [scenario.name, scenario.outcome])).toEqual([
      ["success", "expected"],
      ["reconnect", "expected"],
      ["abortBeforeAudio", "observed"],
      ["abortAfterAudio", "observed"],
      ["missingFinal", "observed"],
      ["noStartCommit", "observed"],
      ["clientTimeout", "unexpected"],
      ["reverify", "expected"],
      ["policyRefused", "expected"],
      ["attestationRefused", "expected"],
    ]);
    expect(probe.opened()).toBe(8);
    const byName = Object.fromEntries(report.scenarios.map((scenario) => [scenario.name, scenario]));
    expect(byName.abortBeforeAudio?.close?.by).toBe("client");
    expect(byName.missingFinal?.detail).toContain("kept the socket open for 30 ms");
    expect(byName.noStartCommit?.detail).toContain("transcription.done arrived");
    expect(byName.success?.sessionID).toMatch(/^sess-/);
    expect(byName.clientTimeout?.detail).toContain("finished within");
    const markdown = probeMarkdown("probe-test", report, { node: "v24.24.0" });
    expect(markdown).toContain("The pin proves the router");
    expect(markdown).toContain("| policyRefused | expected |");
    expect(markdown).toContain("Billing was not read");
  });

  it("does not pass the success scenario on an empty transcript", async () => {
    const probe = dependencies([]);
    const silent = { ...probe, connect: async (routerRepo: string) => {
      if (routerRepo !== settings.routerRepo) {
        throw new RealtimeError("verification", "rejected");
      }
      return fakeConnection(() => fakeSocket("", "idleClose"));
    } };
    const report = await runProbe(silent, settings);
    expect(report.scenarios.find((scenario) => scenario.name === "success")?.outcome).toBe("unexpected");
    expect(report.scenarios.find((scenario) => scenario.name === "reconnect")?.outcome).toBe("unexpected");
  });

  it("keeps the session ID of a scenario that fails", async () => {
    const probe = dependencies(["closeEarly"]);
    const report = await runProbe(probe, settings);
    const success = report.scenarios.find((scenario) => scenario.name === "success");
    expect(success?.outcome).toBe("unexpected");
    expect(success?.sessionID).toMatch(/^sess-/);
  });

  it("records a timeout during streaming as expected, and a scenario that throws as unexpected", async () => {
    const slowClock = { now: () => performance.now(), sleep: (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)) };
    const probe = dependencies(["transcribe", "transcribe", "transcribe", "transcribe", "transcribe", "silent", "transcribe", "transcribe"], {
      clock: slowClock,
      speech: Buffer.alloc(32000),
      verifyWithWrongPin: async () => undefined,
    });
    const report = await runProbe(probe, settings);
    const byName = Object.fromEntries(report.scenarios.map((scenario) => [scenario.name, scenario]));
    expect(byName.clientTimeout?.outcome).toBe("expected");
    expect(byName.clientTimeout?.detail).toMatch(/after [1-3] of 4 chunks/);
    expect(byName.attestationRefused?.outcome).toBe("unexpected");
  });

  it("notices a server that closes after the audio, a done without final, a missing session and an accepted wrong repository", async () => {
    const probe = dependencies(["transcribe", "transcribe", "transcribe", "transcribe", "transcribe", "doneWithoutFinal", "silent"], {
      classifyError: () => "network",
    });
    const accepting = { ...probe, connect: async () => fakeConnection(() => fakeSocket("x", "doneWithoutFinal")) };
    const report = await runProbe(accepting, settings);
    const byName = Object.fromEntries(report.scenarios.map((scenario) => [scenario.name, scenario]));
    expect(byName.missingFinal?.detail).toContain("sent transcription.done without a final commit");
    expect(byName.policyRefused?.outcome).toBe("unexpected");
    expect(byName.attestationRefused?.outcome).toBe("unexpected");
    expect(byName.attestationRefused?.detail).toContain("threw");
  });
});
