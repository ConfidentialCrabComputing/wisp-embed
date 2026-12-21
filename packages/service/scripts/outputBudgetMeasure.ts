import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ClientTool } from "../src/assistantDocument.js";
import { catalogueModelsFrom, createCatalogue, productionCataloguePolicy } from "../src/catalogue.js";
import type { ModelMessage } from "../src/modelRequest.js";
import { streamModel } from "../src/modelStream.js";
import { servicePrompt } from "../src/servicePrompt.js";
import { TurnFailure } from "../src/turnFailure.js";
import { createMeter } from "../src/usageMeter.js";

interface Workload {
  kind: string;
  prompt: string;
  tools: ClientTool[];
}

interface Attempt {
  kind: string;
  rep: number;
  budget: number;
  outcome: string;
  firstTextMs: number | null;
  answeredMs: number | null;
  durationMs: number;
  calls: number;
  textBytes: number;
  inputTokens: number | null;
  outputTokens: number | null;
}

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    from: { type: "string" },
    reps: { type: "string", default: "2" },
    model: { type: "string", default: "kimi-k3-1-pro" },
    budgets: { type: "string", default: "8192,16384" },
  },
});

const turnMaxMs = 300_000;
const stallTimeoutMs = 60_000;

const invoiceTool: ClientTool = {
  name: "getInvoice",
  description:
    "Reads one invoice of the signed-in End User by its ID, with its lines, totals and payment state.",
  parameters: {
    type: "object",
    properties: {
      invoiceID: { type: "string" },
      includeLines: { type: "boolean" },
    },
    required: ["invoiceID"],
    additionalProperties: false,
  },
  timeoutSeconds: 30,
};

const clauses = Array.from(
  { length: 120 },
  (_, index) =>
    `Clause ${index + 1}. The Supplier shall deliver lot ${index + 1} within ${10 + (index % 9)} business days; a delay beyond ${3 + (index % 4)} days gives the Buyer a credit of ${index % 5}.5 % of the lot price, unless clause ${((index * 7) % 120) + 1} applies, in which case the credit is halved and the Buyer must notify the Supplier in writing within ${2 + (index % 3)} days.`,
).join("\n");

const workloads: Workload[] = [
  {
    kind: "longAnswer",
    prompt:
      "Write the complete onboarding handbook for new accountants at Tallyfox, a fictional bookkeeping firm. Give 12 numbered sections, each of at least 450 words, covering tools, month-end close, client communication, VAT returns, payroll, expense audits, security, escalation, quality review, time tracking, training and career path. Do not shorten any section.",
    tools: [],
  },
  {
    kind: "manyCalls",
    prompt:
      "Read invoices INV-1001 to INV-1024 with their lines, all at once in one step, then tell me which ones are overdue and the total still due.",
    tools: [invoiceTool],
  },
  {
    kind: "reasoning",
    prompt:
      "Five accountants (Ada, Ben, Cleo, Dev, Eva) each close exactly one of five client files (Atlas, Birch, Cobalt, Dune, Ember) on a different weekday from Monday to Friday. Ada works before Ben but after the one who closes Cobalt. Dune is closed on Wednesday. Eva closes her file the day after Cleo. Ben does not close Atlas or Ember. The Friday file starts with a letter later in the alphabet than the Monday file. Cleo does not work on Monday. Cleo closes Atlas. Give the full assignment, then prove it is the only one.",
    tools: [],
  },
  {
    kind: "longInput",
    prompt: `Here is a supply contract.\n\n${clauses}\n\nList every clause whose credit can be halved by another clause, with the clause that halves it, then give the largest credit the Buyer can get for a 6-day delay on lot 40, step by step.`,
    tools: [],
  },
];

function requireProxyURL(): string {
  const proxyURL = requireEnv("PROXY_URL");
  if (new URL(proxyURL).protocol !== "https:") {
    throw new Error("PROXY_URL must be an https URL");
  }
  return proxyURL;
}

function positiveIntegers(value: string, option: string): number[] {
  const numbers = value.split(",").map(Number);
  if (numbers.some((number) => !Number.isInteger(number) || number < 1)) {
    throw new Error(`${option} takes positive integers`);
  }
  return numbers;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is not set`);
  }
  return value;
}

async function attempt(
  workload: Workload,
  rep: number,
  budget: number,
  call: Parameters<typeof streamModel>[0],
): Promise<Attempt> {
  const meter = createMeter();
  const messages: ModelMessage[] = [
    { role: "system", content: servicePrompt },
    { role: "user", content: workload.prompt },
  ];
  const started = performance.now();
  let firstTextMs: number | null = null;
  let answeredMs: number | null = null;
  let textBytes = 0;
  let calls = 0;
  let outcome = "completed";
  try {
    const stream = streamModel(
      call,
      {
        messages,
        tools: workload.tools,
        toolsDisabled: false,
        maxOutputTokens: budget,
        callsPerRound: 64,
      },
      AbortSignal.timeout(turnMaxMs),
      meter,
    );
    let step = await stream.next();
    while (!step.done) {
      firstTextMs ??= Math.round(performance.now() - started);
      textBytes += Buffer.byteLength(step.value, "utf8");
      step = await stream.next();
    }
    calls = step.value.length;
    answeredMs = Math.round(performance.now() - started);
  } catch (error) {
    outcome = `error/${String(error)}`;
    if (error instanceof TurnFailure) {
      outcome = `${error.reason}/${error.outcome}`;
    }
  }
  return {
    kind: workload.kind,
    rep,
    budget,
    outcome,
    firstTextMs,
    answeredMs,
    durationMs: Math.round(performance.now() - started),
    calls,
    textBytes,
    inputTokens: meter.reported?.inputTokens ?? null,
    outputTokens: meter.reported?.outputTokens ?? null,
  };
}

function median(numbers: number[]): number | null {
  const sorted = [...numbers].sort((left, right) => left - right);
  if (sorted.length === 0) {
    return null;
  }
  const upper = sorted[Math.floor(sorted.length / 2)] ?? 0;
  if (sorted.length % 2 === 1) {
    return upper;
  }
  const lower = sorted[sorted.length / 2 - 1] ?? 0;
  return Math.round((lower + upper) / 2);
}

function summary(attempts: Attempt[], budgets: number[]): string {
  const rows = budgets.map((budget) => {
    const mine = attempts.filter((entry) => entry.budget === budget);
    const answered = mine.filter((entry) => entry.outcome === "completed");
    const lengthFailures = mine.filter(
      (entry) => entry.outcome === "modelFailed/outputTokenLimit",
    ).length;
    const otherFailures = mine.length - answered.length - lengthFailures;
    const firstText = median(
      answered.flatMap((entry) => entry.firstTextMs ?? []),
    );
    const answeredAt = median(
      answered.flatMap((entry) => entry.answeredMs ?? []),
    );
    const output = mine.reduce(
      (total, entry) => total + (entry.outputTokens ?? 0),
      0,
    );
    return `| ${budget} | ${mine.length} | ${answered.length} | ${lengthFailures} | ${otherFailures} | ${firstText ?? "-"} | ${answeredAt ?? "-"} | ${output} |`;
  });
  const perKind = attempts.map(
    (entry) =>
      `| ${entry.kind} | ${entry.rep} | ${entry.budget} | ${entry.outcome} | ${entry.firstTextMs ?? "-"} | ${entry.answeredMs ?? "-"} | ${entry.durationMs} | ${entry.calls} | ${entry.inputTokens ?? "-"} | ${entry.outputTokens ?? "-"} |`,
  );
  return [
    "| Budget | Attempts | Answered | Length failures | Other failures | Median first text (ms) | Median answered (ms) | Output tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "| Kind | Rep | Budget | Outcome | First text (ms) | Answered (ms) | Duration (ms) | Calls | Input tokens | Output tokens |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...perKind,
  ].join("\n");
}

async function main(): Promise<void> {
  const out = values.out ?? "";
  if (!out) {
    throw new Error("--out is required");
  }
  mkdirSync(out, { recursive: true });
  if (values.from) {
    const recorded = readFileSync(values.from, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Attempt);
    const recordedBudgets = [...new Set(recorded.map((entry) => entry.budget))];
    writeFileSync(join(out, "summary.md"), `${summary(recorded, recordedBudgets)}\n`);
    return;
  }
  const budgets = positiveIntegers(values.budgets, "--budgets");
  const [reps = 1] = positiveIntegers(values.reps, "--reps");
  const proxy = {
    proxyURL: requireProxyURL(),
    assertProxyAttested: () => undefined,
    stallTimeoutMs,
    authorization: `Bearer ${requireEnv("PROXY_SERVICE_CREDENTIAL")}`,
    cacheKeySecret: randomBytes(32),
  };
  const listed = await fetch(`${proxy.proxyURL}/v1/models`, { headers: { "x-wisp-proxy-auth": proxy.authorization } });
  const catalogue = createCatalogue(productionCataloguePolicy, catalogueModelsFrom(await listed.json(), productionCataloguePolicy));
  const model = catalogue.find(values.model);
  if (!model) {
    throw new Error(`${values.model} is not in the catalogue`);
  }
  const call = {
    proxy,
    model,
    assistantID: "output-budget-measure",
    clerkOrganizationID: requireEnv("CLERK_LINKED_ORG"),
  };
  const plan = workloads
    .flatMap((workload) =>
      Array.from({ length: reps }, (_, rep) =>
        budgets.map((budget) => ({ workload, rep: rep + 1, budget })),
      ),
    )
    .flat();
  const attempts = await Promise.all(
    plan.map((entry) => attempt(entry.workload, entry.rep, entry.budget, call)),
  );
  writeFileSync(
    join(out, "attempts.jsonl"),
    attempts.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );
  writeFileSync(join(out, "summary.md"), `${summary(attempts, budgets)}\n`);
  process.stdout.write(`${summary(attempts, budgets)}\n`);
}

await main();
