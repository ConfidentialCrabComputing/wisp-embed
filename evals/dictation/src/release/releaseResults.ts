import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, platform, release, totalmem, type } from "node:os";
import path from "node:path";
import { gitCommit } from "../cli.js";
import { worktreeDirty } from "../realtime/runtime.js";

export interface ReleaseManifest {
  label: string;
  measure: "memory" | "token";
  gitCommit: string;
  dirty: boolean;
  preregistrationSha256: string;
  node: string;
  os: string;
  cpuCount: number;
  machineMemoryBytes: number;
  startedAt: string;
  endedAt: string;
}

export function freeResultDirectory(resultsRoot: string, label: string): string {
  const directory = path.join(resultsRoot, label);
  if (existsSync(directory)) {
    throw new Error(`${directory} already exists; results are never overwritten`);
  }
  return directory;
}

export function appendSample(directory: string, sample: object): void {
  mkdirSync(directory, { recursive: true });
  appendFileSync(path.join(directory, "samples.jsonl"), `${JSON.stringify(sample)}\n`);
}

export function releaseManifest(packageRoot: string, label: string, measure: ReleaseManifest["measure"], sha256: string, startedAt: Date): ReleaseManifest {
  return {
    label,
    measure,
    gitCommit: gitCommit(packageRoot),
    dirty: worktreeDirty(packageRoot),
    preregistrationSha256: sha256,
    node: process.version,
    os: `${type()} ${release()} ${platform()} ${process.arch}`,
    cpuCount: cpus().length,
    machineMemoryBytes: totalmem(),
    startedAt: startedAt.toISOString(),
    endedAt: new Date().toISOString(),
  };
}

export function writeResults(directory: string, manifest: ReleaseManifest, summary: object, markdown: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(directory, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(path.join(directory, "summary.md"), markdown);
}
