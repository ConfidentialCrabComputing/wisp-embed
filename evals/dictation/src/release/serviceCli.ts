import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkedLabel } from "../cli.js";
import { worktreeDirty } from "../realtime/runtime.js";
import { memoryMarkdown, runMemory } from "./memory.js";
import { loadReleasePreregistration } from "./preregistration.js";
import { appendSample, freeResultDirectory, releaseManifest, writeResults } from "./releaseResults.js";
import { dirtyHarnessMessage, flagCount } from "./results.js";
import { runToken, tokenMarkdown } from "./token.js";

const usage = `Usage:
  release:service memory [--label <label>] [--ramps 0,5] [--repeats 1]
  release:service token [--label <label>]`;

const packageRoot = path.join(import.meta.dirname, "..", "..");

function labelOf(value: string | undefined, prefix: string): string {
  return checkedLabel(value ?? `${prefix}-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`);
}

async function run(argv: string[], print: (text: string) => void): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { label: { type: "string" }, ramps: { type: "string" }, repeats: { type: "string" } } });
  if (worktreeDirty(packageRoot)) {
    throw new Error(dirtyHarnessMessage);
  }
  const rampsFlag = values.ramps?.split(",").map((ramp) => flagCount(ramp, "ramps", 0) ?? 0);
  if (rampsFlag && new Set(rampsFlag).size < 2) {
    throw new Error("--ramps needs at least two different ramps to fit a slope");
  }
  const repeatsFlag = flagCount(values.repeats, "repeats");
  const { preregistration: rules, hash: sha256 } = loadReleasePreregistration(packageRoot);
  const startedAt = new Date();
  if (command === "memory") {
    const ramps = rampsFlag ?? rules.memory.ramps;
    const repeats = repeatsFlag ?? rules.memory.repeats;
    const preregistered = values.ramps === undefined && values.repeats === undefined;
    const label = labelOf(values.label, "release-memory");
    const directory = freeResultDirectory(path.join(packageRoot, "results"), label);
    const { summary, samples } = await runMemory({
      rules: { ...rules, memory: { ...rules.memory, ramps, repeats } },
      preregistered,
      onSample: (sample) => appendSample(directory, sample),
      print,
    });
    writeResults(directory, releaseManifest(packageRoot, label, "memory", sha256, startedAt), summary, memoryMarkdown(label, summary, samples));
    print(`Wrote ${directory}: ${summary.verdict}`);
    return 0;
  }
  if (command === "token") {
    const label = labelOf(values.label, "release-token");
    const directory = freeResultDirectory(path.join(packageRoot, "results"), label);
    const summary = await runToken(rules);
    writeResults(directory, releaseManifest(packageRoot, label, "token", sha256, startedAt), summary, tokenMarkdown(label, summary));
    print(`Wrote ${directory}: ${summary.verdict}`);
    return 0;
  }
  print(usage);
  return 2;
}

export async function main(argv: string[], print: (text: string) => void): Promise<number> {
  try {
    return await run(argv, print);
  } catch (error) {
    print(`Error: ${(error as Error).message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), (text) => console.log(text));
  process.exit();
}
