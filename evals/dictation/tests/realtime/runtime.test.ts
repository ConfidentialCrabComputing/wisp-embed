import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { harnessHash, realtimeHarnessHash } from "../../src/cli.js";
import { pinnedRuntimeProblem, toolVersion, worktreeDirty } from "../../src/realtime/runtime.js";

describe("the pinned runtime check", () => {
  it("accepts the Node lines of tinfoil's engines built with OpenSSL 3.5 or later", () => {
    expect(pinnedRuntimeProblem("v24.24.0", "3.5.10")).toBeUndefined();
    expect(pinnedRuntimeProblem("v22.23.4", "3.5.0")).toBeUndefined();
    expect(pinnedRuntimeProblem("v26.12.1", "3.6.0")).toBeUndefined();
    expect(pinnedRuntimeProblem("v27.0.0", "4.0.0")).toBeUndefined();
  });

  it("refuses a Node outside the engines", () => {
    expect(pinnedRuntimeProblem("v22.14.0", "3.5.0")).toContain("outside tinfoil's engines");
    expect(pinnedRuntimeProblem("v25.2.1", "3.6.3")).toContain("outside tinfoil's engines");
    expect(pinnedRuntimeProblem("v24.22.0", "3.5.0")).toContain("outside tinfoil's engines");
  });

  it("refuses an OpenSSL older than 3.5", () => {
    expect(pinnedRuntimeProblem("v22.24.0", "3.0.15+quic")).toContain("needs OpenSSL 3.5");
  });
});

describe("tool probes", () => {
  it("returns the first line of a tool's output, or unavailable", () => {
    expect(toolVersion("node", ["--version"])).toMatch(/^v\d+/);
    expect(toolVersion("definitely-not-a-tool", [])).toBe("unavailable");
  });

  it("sees uncommitted changes anywhere in the repository, except the package's results", () => {
    const root = mkdtempSync(path.join(tmpdir(), "dirty-"));
    execFileSync("git", ["init", "-q", root]);
    const directory = path.join(root, "evals", "dictation");
    mkdirSync(directory, { recursive: true });
    expect(worktreeDirty(directory)).toBe(false);
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "first");
    expect(worktreeDirty(directory)).toBe(false);
    execFileSync("git", ["-C", root, "add", "."]);
    execFileSync("git", ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "lock"]);
    writeFileSync(path.join(root, "pnpm-lock.yaml"), "changed");
    expect(worktreeDirty(directory)).toBe(true);
    execFileSync("git", ["-C", root, "checkout", "-q", "--", "pnpm-lock.yaml"]);
    expect(worktreeDirty(directory)).toBe(false);
    mkdirSync(path.join(directory, "results", "probe"), { recursive: true });
    writeFileSync(path.join(directory, "results", "probe", "probe.json"), "{}");
    expect(worktreeDirty(directory)).toBe(false);
    writeFileSync(path.join(directory, "file.txt"), "x");
    expect(worktreeDirty(directory)).toBe(true);
  });

  it("throws when git cannot read the directory", () => {
    expect(() => worktreeDirty(mkdtempSync(path.join(tmpdir(), "not-a-repository-")))).toThrow();
  });
});

describe("the batch harness hash", () => {
  it("ignores the realtime spike's sources", () => {
    const root = mkdtempSync(path.join(tmpdir(), "harness-"));
    mkdirSync(path.join(root, "src", "realtime"), { recursive: true });
    writeFileSync(path.join(root, "src", "runner.ts"), "a");
    writeFileSync(path.join(root, "src", "realtime", "run.ts"), "b");
    const before = harnessHash(root);
    const realtimeBefore = realtimeHarnessHash(root);
    writeFileSync(path.join(root, "src", "realtime", "run.ts"), "changed");
    expect(harnessHash(root)).toBe(before);
    expect(realtimeHarnessHash(root)).not.toBe(realtimeBefore);
    writeFileSync(path.join(root, "src", "runner.ts"), "changed");
    expect(harnessHash(root)).not.toBe(before);
  });
});
