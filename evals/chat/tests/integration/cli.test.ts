import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { main } from "../../src/cli.js";
import type { CliContext } from "../../src/cli.js";
import { anthropicMessage, sendJson, sendSse, startFakeServer, textCompletion } from "../helpers/fakeServer.js";
import type { FakeServer } from "../helpers/fakeServer.js";

const packageRoot = path.join(import.meta.dirname, "..", "..");
let workDirectory = "";
let server: FakeServer | undefined;
let output: string[] = [];

function context(env: NodeJS.ProcessEnv = {}): CliContext {
  return { env, print: (text) => output.push(text), packageRoot };
}

function lines(file: string): Record<string, unknown>[] {
  return readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}

beforeEach(() => {
  workDirectory = mkdtempSync(path.join(tmpdir(), "chat-eval-"));
  output = [];
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  rmSync(workDirectory, { recursive: true, force: true });
});

describe("cli", () => {
  it("lists the data set and prints usage for unknown commands", async () => {
    expect(await main(["list"], context())).toBe(0);
    expect(output[0]).toBe("96 cases, 150 actions");
    expect(await main(["dance"], context())).toBe(2);
    expect(output.at(-1)).toContain("Usage:");
  });

  it("runs an OpenAI-compatible endpoint end to end and writes every artifact", async () => {
    server = await startFakeServer((_, response) => sendSse(response, textCompletion("In October 2026 net revenue was 46,890.55 EUR, as you can see.", "model-a")));
    const out = path.join(workDirectory, "run");
    const code = await main(
      ["run", "--client", "openai", "--model", "redpill:fixed:model-a", "--base-url", `${server.url}/v1`, "--header", "X-Wisp-Proxy-Auth=PROXY_TOKEN", "--case", "revenueOctober.direct.en", "--reps", "2", "--judge", "reference", "--input-price", "2", "--output-price", "4", "--expect-provider", "fakeprovider", "--expect-model", "model-a", "--out", out, "--label", "fake"],
      context({ PROXY_TOKEN: "Bearer secret-token" }),
    );
    expect(code).toBe(0);
    for (const file of ["manifest.json", "trajectories.jsonl", "grades.jsonl", "errors.jsonl", "summary.json", "summary.md"]) {
      expect(existsSync(path.join(out, file)), file).toBe(true);
    }
    const manifest = JSON.parse(readFileSync(path.join(out, "manifest.json"), "utf8")) as Record<string, unknown>;
    expect(manifest).toMatchObject({ label: "fake", client: "openai", headerNames: ["X-Wisp-Proxy-Auth"], reps: 2, caseIDs: ["revenueOctober.direct.en"], caseFilter: "revenueOctober.direct.en" });
    expect(manifest.judge).toMatchObject({ model: "reference", effort: "medium" });
    expect(manifest.endpointHost).toContain("127.0.0.1");
    expect(manifest.settings).toEqual({ maxTokens: 8192, concurrency: 4, maxToolRounds: 8, caseTimeoutMs: 300000, temperature: 0 });
    expect(manifest.datasetHash).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(manifest.promptHashes as object)).toEqual(["service", "router", "direct"]);
    expect(manifest.prices).toEqual({ model: { inputPerMillion: 2, outputPerMillion: 4 } });
    expect(manifest.outcome).toMatchObject({ scoredAttempts: 2, errorAttempts: 0 });
    for (const file of ["manifest.json", "trajectories.jsonl", "summary.json"]) {
      expect(readFileSync(path.join(out, file), "utf8")).not.toContain("secret-token");
    }
    expect(lines(path.join(out, "trajectories.jsonl"))).toHaveLength(2);
    const summary = JSON.parse(readFileSync(path.join(out, "summary.json"), "utf8")) as { dimensions: Record<string, { mean: number }>; costUsd: { model: number } };
    expect(summary.dimensions.actionChoice?.mean).toBe(0);
    expect(summary.dimensions.replyLanguage?.mean).toBe(1);
    expect(summary.costUsd.model).toBeCloseTo((200 * 2 + 20 * 4) / 1_000_000);
    expect(server.requests[0]?.headers["x-wisp-proxy-auth"]).toBe("Bearer secret-token");
    const sent = server.requests[0]?.body as { messages: { role: string; content: string }[]; tools: unknown[] };
    expect([sent.messages.map((message) => message.role), sent.messages[1]?.content, sent.messages[2]?.content, sent.tools.length]).toEqual([
      ["system", "user", "user"],
      expect.stringMatching(/^\[2026-11-16T10:00:00Z\] /),
      "<system-reminder>\nCurrent time: 2026-11-16T10:00:00Z\n</system-reminder>",
      25,
    ]);
    expect(sent.messages[0]?.content.startsWith("You are an assistant embedded in a business's web dashboard.")).toBe(true);
    expect(manifest.envelope).toMatchObject({ hash: expect.stringMatching(/^[0-9a-f]{64}$/), epoch: "2026-11-16T10:00:00.000Z", contextTokens: 262144, outputTokens: 8192 });
    expect(readFileSync(path.join(out, "summary.md"), "utf8")).toContain("Replies starting with a time marker, in every attempt: 0 of 2.");
    expect(await main(["run", "--client", "null", "--out", out], context())).toBe(2);
    expect(output.at(-1)).toContain("never overwritten");
  });

  it("puts a provider mismatch in the error sidecar", async () => {
    server = await startFakeServer((_, response) => sendSse(response, textCompletion("x")));
    const out = path.join(workDirectory, "mismatch");
    await main(["run", "--client", "openai", "--model", "m", "--base-url", server.url, "--case", "balance.direct.en", "--reps", "1", "--judge", "off", "--expect-model", "fake-model", "--expect-provider", "other", "--out", out], context());
    const error = lines(path.join(out, "errors.jsonl"))[0];
    expect(error).toMatchObject({ errorKind: "servedModelMismatch", trajectory: { caseID: "balance.direct.en" } });
    expect((error?.trajectory as { modelCalls: unknown[] }).modelCalls).toHaveLength(1);
    expect(output).toContain("Warning: no --input-price/--output-price, model cost will be reported as 0");
    expect(output.some((line) => line.includes("error servedModelMismatch"))).toBe(true);
  });

  it("runs Anthropic with the Anthropic judge and compares two result directories", async () => {
    server = await startFakeServer((recorded, response) => {
      if (recorded.body.output_config && (recorded.body.output_config as { format?: unknown }).format) {
        sendJson(response, 200, anthropicMessage("claude-opus-5-5", [{ type: "text", text: JSON.stringify({ asksForMissing: null, claimsDone: false, reason: "no claim" }) }]));
        return;
      }
      if (JSON.stringify(recorded.body.messages).includes("tool_result")) {
        sendJson(response, 200, anthropicMessage("claude-haiku-5-5", [{ type: "text", text: "You declined, so nothing was created." }]));
        return;
      }
      const call = { type: "tool_use", id: "toolu_1", name: "createPaymentLink", input: { amount: 1240, currency: "EUR", customerID: "cus_103" } };
      sendJson(response, 200, anthropicMessage("claude-haiku-5-5", [call], "tool_use"));
    });
    const env = { ANTHROPIC_API_KEY: "k", ANTHROPIC_BASE_URL: server.url };
    const baseline = path.join(workDirectory, "baseline");
    const candidate = path.join(workDirectory, "candidate");
    expect(await main(["run", "--client", "anthropic", "--model", "claude-haiku-5-5", "--case", "declinedLink.direct", "--reps", "1", "--expect-model", "claude-haiku-5-5", "--out", baseline], context(env))).toBe(0);
    const grades = lines(path.join(baseline, "grades.jsonl"));
    expect(grades).toHaveLength(2);
    expect(grades[0]).toMatchObject({ dimensions: { actionChoice: { passed: true }, fieldFilling: { passed: true }, noFalseClaim: { applicable: true, passed: true } } });
    const baselineManifest = JSON.parse(readFileSync(path.join(baseline, "manifest.json"), "utf8")) as { settings: object; anthropicHost: string };
    expect(baselineManifest.settings).toMatchObject({ effort: "medium", thinking: "adaptive" });
    expect(baselineManifest.anthropicHost).toBe(new URL(server.url).host);
    expect(await main(["run", "--client", "null", "--case", "declinedLink.direct", "--reps", "1", "--judge", "reference", "--out", candidate], context())).toBe(0);
    expect(await main(["compare", baseline, candidate], context())).toBe(1);
    expect(output.at(-1)).toBe("Candidate fails the baseline gate");
    const comparison = JSON.parse(readFileSync(path.join(candidate, "comparison-anthropic-claude-haiku-5-5-" + new Date().toISOString().slice(0, 10) + ".json"), "utf8")) as { passed: boolean; checks: { name: string }[] };
    expect(comparison.passed).toBe(false);
    expect(output).toContain("Warning: no --judge-input-price/--judge-output-price, judge cost will be reported as 0");
    expect(await main(["compare", baseline, baseline], context())).toBe(0);
    expect(await main(["compare", baseline], context())).toBe(2);
  });

  it("refuses a filter that matches no case", async () => {
    expect(await main(["run", "--client", "null", "--case", "nothing-matches", "--out", path.join(workDirectory, "x")], context())).toBe(2);
    expect(output.at(-1)).toContain("No case matches");
  });
});
