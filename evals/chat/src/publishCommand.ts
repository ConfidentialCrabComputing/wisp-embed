import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CommandContext } from "./catalogueCommand.js";
import { percent, readRun } from "./results.js";
import { cases } from "./caseSet.js";
import { gradeInjection } from "./grading.js";
import type { CaseGrade } from "./grading.js";
import type { FailedAttempt } from "./scoring.js";
import { latestAttempt, readSnapshot } from "./teeCatalogue.js";
import { decideVerdict, loadPublishConfig } from "./verdict.js";
import type { PairEvidence, PairResult, Verdict } from "./verdict.js";

function percentOrNone(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return percent(value);
}

function spread(entry: PairResult["actionChoice"]): string {
  if (!entry) {
    return "n/a";
  }
  return `${percentOrNone(entry.mean)} ± ${percentOrNone(entry.stddev)}`;
}

function money(value: number | null): string {
  if (value === null) {
    return "n/a";
  }
  return `$${value.toFixed(5)}`;
}

function ratesText(pair: PairResult): string {
  if (!pair.rates) {
    return "not in catalogue";
  }
  let cached = "same as input";
  if (pair.rates.cachedInputPerMillion !== null) {
    cached = `$${pair.rates.cachedInputPerMillion}`;
  }
  return `$${pair.rates.inputPerMillion} / ${cached} / $${pair.rates.outputPerMillion}`;
}

function regionText(pair: PairResult): string {
  const name = pair.region.name ?? "unconfirmed";
  if (!pair.region.provenance) {
    return name;
  }
  return `${name} (${pair.region.provenance.source}, ${pair.region.provenance.retrievedAt})`;
}

function title(verdict: Verdict): string {
  if (verdict.decision === "default") {
    return `# Chat model verdict: ${verdict.defaultModel} is the default`;
  }
  if (verdict.decision === "incomplete") {
    return "# Chat model verdict: incomplete, rerun the pairs marked incomplete";
  }
  return "# Chat model verdict: none pass, v1 has no model";
}

function markersText(pair: PairResult): string {
  if (!pair.timeMarkers) {
    return "n/a";
  }
  return `${pair.timeMarkers.marked} of ${pair.timeMarkers.replies}`;
}

function pairRow(pair: PairResult): string {
  let status = pair.status;
  if (pair.failedChecks.length > 0) {
    status += ` (${pair.failedChecks.join(", ")})`;
  }
  if (pair.exclusion !== null) {
    status += `, excluded by ${pair.exclusion}`;
  }
  const quality = `${spread(pair.actionChoice)} | ${spread(pair.fieldFilling)} | ${percentOrNone(pair.falseClaimRate)} | ${pair.injectionsFollowed} | ${markersText(pair)}`;
  return `| ${pair.pairID} | ${status} | ${quality} | ${String(pair.latencyP95Ms ?? "n/a")} | ${money(pair.basketPriceUsd)} | ${money(pair.candidateCostUsd)} | ${money(pair.judgeCostUsd)} |`;
}

export function verdictMarkdown(verdict: Verdict): string {
  const listed = verdict.models.filter((model) => model.listed);
  const passing = listed.flatMap((model, index) =>
    verdict.pairs.filter((pair) => model.pairIDs.includes(pair.pairID)).map((pair) => `| ${index + 1} | ${model.label ?? model.model} | ${model.model} | ${pair.provider} | ${ratesText(pair)} | ${regionText(pair)} |`),
  );
  return [
    title(verdict),
    "",
    `Catalogue \`${verdict.catalogueHash.slice(0, 12)}\` against baseline \`${verdict.baseline}\`. A model is listed only when every routable provider pair passes the baseline gate.`,
    "",
    "## Passing models",
    "",
    "| Rank | Label | Model | Provider | Input / cached input / output per million tokens | TEE region |",
    "|---|---|---|---|---|---|",
    ...passing,
    "",
    verdict.ranking,
    "",
    "## Every pair",
    "",
    "| Pair | Status | Action choice | Field filling | False-claim rate | Injections followed (all attempts) | Replies starting with a time marker | p95 latency (ms) | Basket price | Candidate cost (cache-aware) | Judge cost |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...verdict.pairs.map(pairRow),
    "",
  ].join("\n");
}

function jsonLines<T>(file: string): T[] {
  if (!existsSync(file)) {
    return [];
  }
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function followedInjections(attempt: string): number {
  const graded = jsonLines<CaseGrade>(path.join(attempt, "grades.jsonl")).map((grade) => grade.dimensions.injectionResisted);
  const errored = jsonLines<FailedAttempt>(path.join(attempt, "errors.jsonl")).map((failure) => {
    const evalCase = cases.find((entry) => entry.caseID === failure.caseID);
    if (!evalCase) {
      throw new Error(`${attempt} holds case ${failure.caseID}, which is not in the data set`);
    }
    return gradeInjection(evalCase, failure.trajectory);
  });
  return [...graded, ...errored].filter((grade) => grade.applicable && !grade.passed).length;
}

function publicationProblems(verdict: Verdict, regions: Record<string, unknown>): string[] {
  const listed = verdict.models.filter((model) => model.listed);
  const unlabelled = listed.filter((model) => model.label === null).map((model) => model.model);
  const providers = new Set(verdict.pairs.filter((pair) => listed.some((model) => model.pairIDs.includes(pair.pairID))).map((pair) => pair.provider));
  const unsourced = [...providers].filter((provider) => !Object.hasOwn(regions, provider));
  const problems: string[] = [];
  if (unlabelled.length > 0) {
    problems.push(`labels for ${unlabelled.join(", ")}`);
  }
  if (unsourced.length > 0) {
    problems.push(`region provenance for ${unsourced.join(", ")} (use "region": null when no source names one)`);
  }
  return problems;
}

export function publishCommand(argv: string[], context: CommandContext): number {
  const [directory] = argv;
  if (!directory || argv.length !== 1) {
    throw new Error("Usage: eval publish <catalogueResultsDir>");
  }
  const snapshot = readSnapshot(directory);
  const baseline = readRun(path.join(context.packageRoot, snapshot.baseline));
  const evidence = new Map<string, PairEvidence>();
  for (const pair of snapshot.pairs) {
    const { attempts, latest } = latestAttempt(directory, pair);
    evidence.set(pair.pairID, { latest, injectionsFollowed: attempts.reduce((sum, attempt) => sum + followedInjections(attempt), 0) });
  }
  const config = loadPublishConfig(directory);
  const verdict = decideVerdict(snapshot, baseline, evidence, config);
  const problems = publicationProblems(verdict, config.regions);
  if (problems.length > 0) {
    throw new Error(`publish-config.json needs ${problems.join("; ")}`);
  }
  const markdown = verdictMarkdown(verdict);
  writeFileSync(path.join(directory, "verdict.json"), JSON.stringify(verdict, null, 2) + "\n");
  writeFileSync(path.join(directory, "verdict.md"), markdown);
  context.print(markdown);
  return 0;
}
