import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stderrSink } from "../../src/log.js";
import { call, operatorToken, secretOf, testDocument } from "../helpers/api.js";
import type { CallOptions, CreatedKey, TestAssistant } from "../helpers/api.js";
import { errorMarker } from "../helpers/fakeProxy.js";
import type { Scenario } from "../helpers/fakeProxy.js";
import { postTurn, rawFrames, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const userMarker = "MARKER-USER-MESSAGE-91c2";
const replyMarker = "MARKER-MODEL-REPLY-44de";
const promptMarker = "MARKER-PROMPT-7f31";
const scenarios: Scenario[] = ["reply", "unavailable", "html", "badMetadata", "malformedChunk", "inBandError", "dropMidStream", "stall"];

let stack: Stack;
let captured: string[];

beforeEach(async () => {
  captured = [];
  const capture = (...parts: unknown[]) => {
    captured.push(parts.map(String).join(" "));
    return true;
  };
  vi.spyOn(process.stderr, "write").mockImplementation(capture);
  vi.spyOn(process.stdout, "write").mockImplementation(capture);
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(capture);
  }
  stack = await startStack({}, stderrSink);
});

afterEach(async () => {
  await stack.close();
  vi.restoreAllMocks();
});

describe("content and credentials stay out of logs, paths, headers and the browser stream", () => {
  it("never writes a marker or a token to any output, path or header", async () => {
    let clock = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    for (const scenario of scenarios) {
      clock += 2 * 3600 * 1000;
      stack.fake.set({ scenario, deltas: [`Sure ${replyMarker}`] });
      await stack.conversation.sendMessage(`Please ${userMarker}`);
    }
    const refreshTokens = [stack.fake.initialRefreshToken, ...stack.fake.issued];
    const bearers = stack.fake.requests.map((request) => String(request.headers["x-wisp-proxy-auth"] ?? "").slice("Bearer ".length)).filter(Boolean);
    expect(stack.fake.issued).toHaveLength(scenarios.length);
    const secondProviderAfterUnavailable = 1;
    expect(bearers.length).toBe(scenarios.length + secondProviderAfterUnavailable);
    const output = captured.join("\n");
    expect(output).toContain('"outcome":"completed"');
    for (const secret of [userMarker, replyMarker, errorMarker, ...refreshTokens, ...bearers]) {
      expect(output).not.toContain(secret);
    }
    const visible = [...stack.sdkRequests.map((request) => `${request.url} ${request.headers}`), ...stack.fake.requests.map((request) => `${request.path} ${JSON.stringify(request.headers)}`)].join("\n");
    for (const marker of [userMarker, replyMarker, errorMarker]) {
      expect(visible).not.toContain(marker);
    }
  });

  it("sends the browser only numbered events, never an upstream body, usage or token", async () => {
    for (const scenario of scenarios) {
      stack.fake.set({ scenario, deltas: ["Sure"] });
      const response = await postTurn(stack.service.url, stack.assistant.assistantID, JSON.stringify({ message: { text: "Hi" } }));
      const body = await response.text();
      const events = rawFrames(body).map((frame) => frame.event);
      expect(events.map((event) => event.seq)).toEqual(events.map((_event, index) => index + 1));
      expect(events.filter((event) => event.kind.startsWith("turn.")).map((event) => event.seq)).toEqual([events.length]);
      const seen = `${JSON.stringify([...response.headers])}\n${body}`;
      for (const leak of [errorMarker, "usage", "prompt_tokens", "resolved_", "Bearer", "refresh"]) {
        expect(seen).not.toContain(leak);
      }
    }
  });

  it("never writes an API key or prompt content to any output, path or header", async () => {
    const visible: string[] = [];
    const request = async <T>(method: string, path: string, options: CallOptions) => {
      const response = await call<T>(stack.service.url, method, path, options);
      visible.push(`${method} ${path} ${JSON.stringify([...response.headers])}`);
      return response;
    };
    const prompt = { template: `Answer as ${promptMarker} for {{plan}}.`, variables: ["plan"] };
    const assistant = await request<TestAssistant>("POST", "/v1/assistants", { key: stack.key, body: testDocument({ name: promptMarker, prompt }) });
    const itemPath = `/v1/assistants/${assistant.body.assistantID}`;
    const created = await request<CreatedKey>("POST", "/v1/api-keys", { key: stack.key, body: { name: promptMarker } });
    const scoped = await request<CreatedKey>("POST", "/v1/api-keys", { key: stack.key, body: { name: "scoped", assistantIDs: [assistant.body.assistantID] } });
    await request("GET", "/v1/assistants", { key: created.body.key });
    await request("GET", itemPath, { key: scoped.body.key });
    await request("PUT", itemPath, { key: scoped.body.key, body: testDocument({ name: `${promptMarker}-2`, prompt }) });
    await request("PUT", itemPath, { key: scoped.body.key, body: testDocument({ name: promptMarker, prompt, retentionMinutes: 1 }) });
    await request("POST", "/v1/api-keys", { key: scoped.body.key, body: { name: promptMarker } });
    await request("GET", "/v1/api-keys", { key: created.body.key });
    await request("DELETE", `/v1/api-keys/${created.body.keyID}`, { key: stack.key });
    await request("GET", "/v1/assistants", { key: created.body.key });
    await request("GET", "/v1/assistants", { key: `${scoped.body.key.slice(0, -1)}0` });
    for (const scenario of scenarios) {
      stack.fake.set({ scenario, deltas: ["Sure"] });
      const turn = await postTurn(stack.service.url, assistant.body.assistantID, JSON.stringify({ message: { text: "Hi" } }));
      await turn.text();
      visible.push(`POST /v1/assistants/${assistant.body.assistantID}/turns ${JSON.stringify([...turn.headers])}`);
    }
    const keys = [stack.key, created.body.key, scoped.body.key];
    const secrets = [...keys, ...keys.map(secretOf)];
    const output = captured.join("\n");
    expect(output).toContain('"route":"/v1/api-keys/:keyID"');
    expect(output).toContain('"outcome":"forbidden"');
    await request("PUT", `/v1/operator/organizations/${stack.organization.organizationID}/monthly-token-limit`, { operator: operatorToken, body: { monthlyTokenLimit: 1 } });
    for (const secret of [...secrets, promptMarker, operatorToken]) {
      expect(output).not.toContain(secret);
      expect(visible.join("\n")).not.toContain(secret);
    }
    const proxySeen = JSON.stringify(stack.fake.requests);
    expect(proxySeen).toContain(promptMarker);
    expect(JSON.stringify(stack.fake.requests.map((proxyRequest) => [proxyRequest.path, proxyRequest.headers]))).not.toContain(promptMarker);
    for (const secret of secrets) {
      expect(proxySeen).not.toContain(secret);
    }
  });
});
