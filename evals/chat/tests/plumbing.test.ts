import { describe, expect, it, vi } from "vitest";
import { withRetry } from "../src/clients/retry.js";
import type { RetryPolicy } from "../src/clients/retry.js";
import { readSSE } from "../src/clients/sse.js";
import { parseRunOptions } from "../src/runOptions.js";
import { InfraError } from "../src/types.js";

async function* bytes(parts: string[]): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield new TextEncoder().encode(part);
  }
}

async function events(parts: string[]) {
  const collected = [];
  for await (const event of readSSE(bytes(parts))) {
    collected.push(event);
  }
  return collected;
}

describe("readSSE", () => {
  it("treats a CR closing one chunk and an LF opening the next as one line ending", async () => {
    expect(await events(["data: b\r", "\ndata: c\r\n\r\n"])).toEqual([{ event: "message", data: "b\nc" }]);
  });

  it("accepts lone CR line endings, even across chunks", async () => {
    expect(await events(["data: a\r\r", "data: b\r", "\rdata: c\r"])).toEqual([
      { event: "message", data: "a" },
      { event: "message", data: "b" },
      { event: "message", data: "c" },
    ]);
  });

  it("handles split frames, CRLF, comments, named events and multi-line data", async () => {
    const parsed = await events([": keepalive\r\n\r\nevent: meta", "data\r\ndata: {\"a\":1}\r", "\n\r\ndata: one\ndata: two\n\n", "data: last"]);
    expect(parsed).toEqual([
      { event: "metadata", data: "{\"a\":1}" },
      { event: "message", data: "one\ntwo" },
      { event: "message", data: "last" },
    ]);
  });
});

function policy(sleep = vi.fn(async () => undefined)): RetryPolicy {
  return { maxAttempts: 3, baseDelayMs: 100, sleep, random: () => 1 };
}

describe("withRetry", () => {
  const signal = new AbortController().signal;

  it("retries retryable errors with backoff or Retry-After and counts attempts", async () => {
    const sleep = vi.fn(async () => undefined);
    const work = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new InfraError("rateLimited", "429", 2000))
      .mockRejectedValueOnce(new InfraError("server", "500"))
      .mockResolvedValueOnce("ok");
    const result = await withRetry(work, policy(sleep), signal);
    expect(result).toMatchObject({ value: "ok", attempts: 3 });
    expect(sleep.mock.calls.map((entry) => (entry as unknown[])[0])).toEqual([2000, 200]);
  });

  it("does not retry request errors and stops after the last attempt", async () => {
    await expect(withRetry(async () => Promise.reject(new InfraError("request", "400")), policy(), signal)).rejects.toMatchObject({ kind: "request" });
    const work = vi.fn(async () => Promise.reject(new InfraError("network", "down")));
    await expect(withRetry(work, policy(), signal)).rejects.toMatchObject({ kind: "network" });
    expect(work).toHaveBeenCalledTimes(3);
  });

  it("keeps retrying a failing provider for longer than the proxy's 30-second down window", async () => {
    const { defaultRetryPolicy } = await import("../src/clients/retry.js");
    const sleep = vi.fn(async () => undefined);
    const work = vi.fn(async () => Promise.reject(new InfraError("server", "502")));
    await expect(withRetry(work, { ...defaultRetryPolicy, sleep, random: () => 0 }, signal)).rejects.toMatchObject({ kind: "server" });
    const waited = sleep.mock.calls.reduce((total, entry) => total + Number((entry as unknown[])[0]), 0);
    expect(waited).toBeGreaterThan(30_000);
  });

  it("aborts a pending backoff", async () => {
    const { sleep } = await import("../src/clients/retry.js");
    const controller = new AbortController();
    const waiting = sleep(10_000, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ kind: "timeout" });
    await expect(sleep(1, new AbortController().signal)).resolves.toBeUndefined();
  });
});

describe("parseRunOptions", () => {
  it("applies defaults and reads headers from the environment", () => {
    const options = parseRunOptions(
      ["--client", "openai", "--model", "m", "--base-url", "http://x/v1", "--expect-model", "m", "--header", "X-Wisp-Proxy-Auth=TOKEN", "--header", "Authorization=KEY", "--input-price", "1", "--output-price", "2"],
      { TOKEN: "Bearer t", KEY: "Bearer k" },
    );
    expect(options).toMatchObject({ reps: 3, concurrency: 4, effort: "medium", judge: "claude-opus-5-5", maxToolRounds: 8 });
    expect(options.headers).toEqual({ "X-Wisp-Proxy-Auth": "Bearer t", Authorization: "Bearer k" });
    expect(options.modelPrices).toEqual({ inputPerMillion: 1, outputPerMillion: 2 });
    expect(options.judgePrices).toBeUndefined();
  });

  it("names scripted clients after themselves", () => {
    expect(parseRunOptions(["--client", "oracle"], {}).model).toBe("oracle");
    expect(parseRunOptions(["--client", "anthropic", "--model", "claude-haiku-5-5"], {}).expectModel).toBe("claude-haiku-5-5");
  });

  it("rejects invalid input", () => {
    expect(() => parseRunOptions(["--client", "gpt"], {})).toThrow("--client");
    expect(() => parseRunOptions(["--client", "anthropic"], {})).toThrow("--model");
    expect(() => parseRunOptions(["--client", "openai", "--model", "m"], {})).toThrow("--base-url");
    expect(() => parseRunOptions(["--client", "openai", "--model", "m", "--base-url", "http://x"], {})).toThrow("--expect-model");
    expect(() => parseRunOptions(["--client", "null", "--reps", "0"], {})).toThrow("--reps");
    expect(() => parseRunOptions(["--client", "null", "--effort", "huge"], {})).toThrow("--effort");
    expect(() => parseRunOptions(["--client", "null", "--header", "X=MISSING"], {})).toThrow("--header");
    expect(() => parseRunOptions(["--client", "null", "--label", "../../outside"], {})).toThrow("--label");
    expect(() => parseRunOptions(["--client", "null", "--label", ".hidden"], {})).toThrow("--label");
    expect(() => parseRunOptions(["--client", "null", "--input-price", "1"], {})).toThrow("--input-price and --output-price");
    expect(() => parseRunOptions(["--client", "null", "--judge-input-price", "x", "--judge-output-price", "1"], {})).toThrow("--judge-input-price");
    expect(() => parseRunOptions(["--client", "null", "--input-price=-1", "--output-price", "1"], {})).toThrow("non-negative");
  });
});
