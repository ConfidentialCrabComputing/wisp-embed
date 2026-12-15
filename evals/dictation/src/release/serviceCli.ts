import { appendFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { checkedLabel } from "../cli.js";
import { memoryMarkdown, runMemory } from "./memory.js";
import { loadReleasePreregistration } from "./preregistration.js";
import { releaseManifest, reserveResultDirectory, writeResults } from "./releaseResults.js";
import { runToken, tokenMarkdown } from "./token.js";

const usage = `Usage:
  release:service memory [--label <label>] [--ramps 0,5] [--repeats 1]
  release:service token [--label <label>]`;

const packageRoot = path.join(import.meta.dirname, "..", "..");

function labelOf(value: string | undefined, prefix: string): string {
  return checkedLabel(value ?? `${prefix}-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}`);
}

export async function main(argv: string[], print: (text: string) => void): Promise<number> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({ args: rest, options: { label: { type: "string" }, ramps: { type: "string" }, repeats: { type: "string" } } });
  const { preregistration: rules, hash: sha256 } = loadReleasePreregistration(packageRoot);
  const startedAt = new Date();
  if (command === "memory") {
    const ramps = values.ramps?.split(",").map(Number) ?? rules.memory.ramps;
    const repeats = Number(values.repeats ?? rules.memory.repeats);
    const preregistered = values.ramps === undefined && values.repeats === undefined;
    const label = labelOf(values.label, "release-memory");
    const directory = reserveResultDirectory(path.join(packageRoot, "results"), label);
    const { summary, samples } = await runMemory({
      rules: { ...rules, memory: { ...rules.memory, ramps, repeats } },
      preregistered,
      onSample: (sample) => appendFileSync(path.join(directory, "samples.jsonl"), `${JSON.stringify(sample)}\n`),
      print,
    });
    writeResults(directory, releaseManifest(packageRoot, label, "memory", sha256, startedAt), summary, memoryMarkdown(label, summary, samples));
    print(`Wrote ${directory}: ${summary.verdict}`);
    return 0;
  }
  if (command === "token") {
    const label = labelOf(values.label, "release-token");
    const directory = reserveResultDirectory(path.join(packageRoot, "results"), label);
    const summary = await runToken(rules);
    writeResults(directory, releaseManifest(packageRoot, label, "token", sha256, startedAt), summary, tokenMarkdown(label, summary));
    print(`Wrote ${directory}: ${summary.verdict}`);
    return 0;
  }
  print(usage);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), (text) => console.log(text));
  process.exit();
}
