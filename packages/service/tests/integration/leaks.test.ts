import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stderrSink } from "../../src/log.js";
import { errorMarker } from "../helpers/fakeProxy.js";
import type { Scenario } from "../helpers/fakeProxy.js";
import { postTurn, rawFrames, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const userMarker = "MARKER-USER-MESSAGE-91c2";
const replyMarker = "MARKER-MODEL-REPLY-44de";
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
    expect(bearers.length).toBe(scenarios.length);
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
      const response = await postTurn(stack.service.url, JSON.stringify({ message: { text: "Hi" } }));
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
});
