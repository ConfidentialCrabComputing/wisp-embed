import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkedLabel, gitCommit } from "../cli.js";
import { toolVersion } from "../realtime/runtime.js";
import type { ReleasePreregistration } from "./preregistration.js";
import { loadReleasePreregistration } from "./preregistration.js";

export interface ResultsContext {
  print: (text: string) => void;
  packageRoot: string;
  resultsRoot: string;
  runtime: { node: string; openssl: string };
  dirty: (directory: string) => boolean;
}

export const dirtyHarnessMessage = "Commit the harness first: a run records the commit it was made from";

export function verdictText(passes: boolean): string {
  if (passes) {
    return "passes";
  }
  return "fails";
}

export function percentText(rate: number | null | undefined): string {
  if (rate === null || rate === undefined) {
    return "—";
  }
  return `${(rate * 100).toFixed(1)}%`;
}

export function flagMinutes(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--minutes must be a positive number, not ${value}`);
  }
  return parsed;
}

export function flagCount(value: string | undefined, flag: string, minimum = 1): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`--${flag} must be an integer of at least ${minimum}, not ${value}`);
  }
  return parsed;
}

export interface Opened {
  directory: string;
  preregistration: ReleasePreregistration;
  manifest: Record<string, unknown>;
}

export function open(command: string, label: string | undefined, context: ResultsContext, extra: Record<string, unknown>): Opened {
  if (context.dirty(context.packageRoot)) {
    throw new Error(dirtyHarnessMessage);
  }
  const { preregistration, hash } = loadReleasePreregistration(context.packageRoot);
  const name = checkedLabel(label ?? `release-${command}-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`);
  const directory = path.join(context.resultsRoot, name);
  if (existsSync(directory)) {
    throw new Error(`${directory} already exists; results are never overwritten`);
  }
  mkdirSync(directory, { recursive: true });
  const manifest = {
    label: name,
    command,
    createdAt: new Date().toISOString(),
    gitCommit: gitCommit(context.packageRoot),
    gitDirty: false,
    preregistrationHash: hash,
    runtime: { node: context.runtime.node, openssl: context.runtime.openssl, ffmpeg: toolVersion("ffmpeg", ["-version"]), platform: process.platform },
    ...extra,
  };
  writeFileSync(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { directory, preregistration, manifest };
}

export function close(opened: Opened, summary: unknown, markdown: string, context: ResultsContext): void {
  writeFileSync(path.join(opened.directory, "manifest.json"), JSON.stringify({ ...opened.manifest, endedAt: new Date().toISOString() }, null, 2) + "\n");
  writeFileSync(path.join(opened.directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  writeFileSync(path.join(opened.directory, "summary.md"), markdown);
  context.print(markdown);
  context.print(`Results written to ${opened.directory}`);
}

export function append(directory: string, file: string, record: unknown): void {
  appendFileSync(path.join(directory, file), JSON.stringify(record) + "\n");
}

