import { parseArgs } from "node:util";
import { efforts } from "./types.js";
import type { Effort } from "./types.js";
import type { Prices } from "./scoring.js";

const runOptionSpec = {
  client: { type: "string" },
  model: { type: "string" },
  "base-url": { type: "string" },
  header: { type: "string", multiple: true },
  "header-command": { type: "string", multiple: true },
  effort: { type: "string", default: "medium" },
  "max-tokens": { type: "string", default: "8192" },
  reps: { type: "string", default: "3" },
  concurrency: { type: "string", default: "4" },
  case: { type: "string" },
  label: { type: "string" },
  out: { type: "string" },
  judge: { type: "string", default: "claude-opus-5-5" },
  "judge-effort": { type: "string", default: "medium" },
  "input-price": { type: "string" },
  "output-price": { type: "string" },
  "judge-input-price": { type: "string" },
  "judge-output-price": { type: "string" },
  "expect-model": { type: "string" },
  "expect-provider": { type: "string" },
  "max-tool-rounds": { type: "string", default: "8" },
  "case-timeout-ms": { type: "string", default: "300000" },
  "stop-after-errors": { type: "string" },
} as const;

const clientKinds = ["openai", "anthropic", "oracle", "null"] as const;
export type ClientKind = (typeof clientKinds)[number];

export interface RunOptions {
  client: ClientKind;
  model: string;
  baseURL?: string;
  headers: Record<string, string>;
  headerCommands: Record<string, string>;
  effort: Effort;
  maxTokens: number;
  reps: number;
  concurrency: number;
  caseFilter?: string;
  label: string;
  out?: string;
  judge: string;
  judgeEffort: Effort;
  modelPrices?: Prices;
  judgePrices?: Prices;
  expectModel?: string;
  expectProvider?: string;
  maxToolRounds: number;
  caseTimeoutMs: number;
  stopAfterErrors?: number;
}

function positiveInteger(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`--${name} must be a positive integer`);
  }
  return parsed;
}

function effort(name: string, value: string): Effort {
  const found = efforts.find((entry) => entry === value);
  if (!found) {
    throw new Error(`--${name} must be one of ${efforts.join(", ")}`);
  }
  return found;
}

function prices(flag: string, input: string | undefined, output: string | undefined): Prices | undefined {
  if (input === undefined && output === undefined) {
    return undefined;
  }
  const inputPerMillion = Number(input);
  const outputPerMillion = Number(output);
  if (!Number.isFinite(inputPerMillion) || !Number.isFinite(outputPerMillion) || inputPerMillion < 0 || outputPerMillion < 0) {
    throw new Error(`--${flag}input-price and --${flag}output-price must both be given as non-negative numbers`);
  }
  return { inputPerMillion, outputPerMillion };
}

function stopAfter(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  return positiveInteger("stop-after-errors", value);
}

function headerCommands(entries: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const separator = entry.indexOf("=");
    const name = entry.slice(0, separator);
    const command = entry.slice(separator + 1);
    if (separator < 1 || !command) {
      throw new Error(`--header-command ${entry} must be Name=<command printing the value>`);
    }
    result[name] = command;
  }
  return result;
}

function headers(entries: string[], env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const [name, variable] = entry.split("=");
    const value = env[variable ?? ""];
    if (!name || !variable || value === undefined) {
      throw new Error(`--header ${entry} must be Name=ENV_VARIABLE with the variable set`);
    }
    if (!/^[\x21-\x7e][\x20-\x7e]*$/.test(value)) {
      throw new Error(`--header ${name}: ${variable} does not hold a single printable header value`);
    }
    result[name] = value;
  }
  return result;
}

export function parseRunOptions(argv: string[], env: NodeJS.ProcessEnv): RunOptions {
  const { values } = parseArgs({ args: argv, options: runOptionSpec, strict: true });
  const client = clientKinds.find((kind) => kind === values.client);
  if (!client) {
    throw new Error(`--client must be one of ${clientKinds.join(", ")}`);
  }
  let model = values.model ?? "";
  if (client === "oracle" || client === "null") {
    model = client;
  }
  if (!model) {
    throw new Error("--model is required");
  }
  if (client === "openai" && !values["base-url"]) {
    throw new Error("--base-url is required for --client openai");
  }
  const parsedHeaders = headers(values.header ?? [], env);
  const label = values.label ?? `${client}-${model}-${new Date().toISOString().slice(0, 10)}`.replace(/[^\w.-]+/g, "-");
  if (!/^[\w][\w.-]*$/.test(label)) {
    throw new Error("--label may only contain letters, digits, '.', '_' and '-'");
  }
  let expectModel = values["expect-model"];
  if (client === "anthropic" && !expectModel) {
    expectModel = model;
  }
  if (client === "openai" && !expectModel) {
    throw new Error("--expect-model is required for --client openai, so a run never scores a different model");
  }
  return {
    client,
    model,
    baseURL: values["base-url"],
    headers: parsedHeaders,
    headerCommands: headerCommands(values["header-command"] ?? []),
    effort: effort("effort", values.effort),
    maxTokens: positiveInteger("max-tokens", values["max-tokens"]),
    reps: positiveInteger("reps", values.reps),
    concurrency: positiveInteger("concurrency", values.concurrency),
    caseFilter: values.case,
    label,
    out: values.out,
    judge: values.judge,
    judgeEffort: effort("judge-effort", values["judge-effort"]),
    modelPrices: prices("", values["input-price"], values["output-price"]),
    judgePrices: prices("judge-", values["judge-input-price"], values["judge-output-price"]),
    expectModel,
    expectProvider: values["expect-provider"],
    maxToolRounds: positiveInteger("max-tool-rounds", values["max-tool-rounds"]),
    caseTimeoutMs: positiveInteger("case-timeout-ms", values["case-timeout-ms"]),
    stopAfterErrors: stopAfter(values["stop-after-errors"]),
  };
}
