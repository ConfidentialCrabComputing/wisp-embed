import Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createAnthropicClient, toInfraError } from "../../src/clients/anthropicClient.js";
import { createAnthropicJudge } from "../../src/judge.js";
import type { ModelRequest } from "../../src/types.js";
import { InfraError } from "../../src/types.js";
import { anthropicMessage, sendJson, startFakeServer } from "../helpers/fakeServer.js";
import type { FakeServer, Handler } from "../helpers/fakeServer.js";

let server: FakeServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function sdkWith(handler: Handler): Promise<Anthropic> {
  server = await startFakeServer(handler);
  return new Anthropic({ apiKey: "test-key", baseURL: server.url });
}

const thinking = { type: "thinking", thinking: "", signature: "sig" };

const request: ModelRequest = {
  system: "system prompt",
  tools: [{ name: "getBalance", description: "Balance", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } }],
  messages: [
    { role: "user", text: "look", images: [{ mediaType: "image/png", base64: "AAAA" }] },
    { role: "assistant", text: "", toolCalls: [{ callID: "t1", name: "getBalance", arguments: {} }], providerContent: [thinking, { type: "tool_use", id: "t1", name: "getBalance", input: {} }] },
    { role: "tool", callID: "t1", name: "getBalance", content: "{\"status\":\"ok\"}" },
    { role: "assistant", text: "Two calls", toolCalls: [{ callID: "t2", name: "getBalance", arguments: {} }, { callID: "t3", name: "getBalance", arguments: {} }] },
    { role: "tool", callID: "t2", name: "getBalance", content: "a" },
    { role: "tool", callID: "t3", name: "getBalance", content: "b" },
  ],
};

const signal = () => new AbortController().signal;

describe("Anthropic client", () => {
  it("maps the conversation to the Messages API and the reply back", async () => {
    const sdk = await sdkWith((_, response) =>
      sendJson(response, 200, anthropicMessage("claude-haiku-5-5", [thinking, { type: "text", text: "Done" }, { type: "tool_use", id: "t4", name: "getBalance", input: { a: 1 } }], "tool_use")),
    );
    const client = createAnthropicClient({ model: "claude-haiku-5-5", effort: "medium", maxTokens: 8192, client: sdk });
    const reply = await client.complete(request, signal());
    const body = server?.requests[0]?.body ?? {};
    expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 8192, system: "system prompt", thinking: { type: "adaptive" }, output_config: { effort: "medium" } });
    expect(body.temperature).toBeUndefined();
    expect(body.tools).toEqual([{ name: "getBalance", description: "Balance", input_schema: { type: "object", properties: {}, required: [], additionalProperties: false } }]);
    const messages = body.messages as { role: string; content: unknown[] }[];
    expect(messages[0]?.content).toEqual([{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }, { type: "text", text: "look" }]);
    expect(messages[1]?.content[0]).toEqual(thinking);
    expect(messages[2]).toEqual({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "{\"status\":\"ok\"}" }] });
    expect(messages[3]?.content).toEqual([{ type: "text", text: "Two calls" }, { type: "tool_use", id: "t2", name: "getBalance", input: {} }, { type: "tool_use", id: "t3", name: "getBalance", input: {} }]);
    expect(messages[4]?.content).toHaveLength(2);
    expect(reply).toMatchObject({ text: "Done", stopReason: "toolCalls", servedModel: "claude-haiku-5-5", toolCalls: [{ callID: "t4", name: "getBalance", arguments: { a: 1 } }] });
    expect(reply.usage).toEqual({ inputTokens: 200, outputTokens: 20, cachedInputTokens: 50 });
    expect(reply.providerContent).toHaveLength(3);
  });

  it("keeps non-object tool input as raw arguments", async () => {
    const sdk = await sdkWith((_, response) => sendJson(response, 200, anthropicMessage("m", [{ type: "tool_use", id: "t9", name: "getBalance", input: [1] }], "tool_use")));
    const client = createAnthropicClient({ model: "m", effort: "low", maxTokens: 10, client: sdk });
    expect((await client.complete(request, signal())).toolCalls).toEqual([{ callID: "t9", name: "getBalance", arguments: {}, rawArguments: "[1]" }]);
  });

  it("maps stop reasons", async () => {
    for (const [stop, expected] of [["max_tokens", "truncated"], ["refusal", "refusal"], ["pause_turn", "other"], ["end_turn", "end"]]) {
      const sdk = await sdkWith((_, response) => sendJson(response, 200, anthropicMessage("m", [{ type: "text", text: "x" }], stop)));
      const client = createAnthropicClient({ model: "m", effort: "low", maxTokens: 10, client: sdk });
      expect((await client.complete(request, signal())).stopReason).toBe(expected);
      await server?.close();
      server = undefined;
    }
  });

  it("maps API errors to infrastructure errors without SDK retries", async () => {
    const statuses: [number, string][] = [[429, "rateLimited"], [529, "server"], [400, "request"]];
    for (const [status, kind] of statuses) {
      const sdk = await sdkWith((_, response) => sendJson(response, status, { type: "error", error: { type: "x", message: "nope" } }, { "retry-after": "2" }));
      const client = createAnthropicClient({ model: "m", effort: "low", maxTokens: 10, client: sdk });
      await expect(client.complete(request, signal())).rejects.toMatchObject({ kind });
      expect(server?.requests).toHaveLength(1);
      await server?.close();
      server = undefined;
    }
    const offline = createAnthropicClient({ model: "m", effort: "low", maxTokens: 10, client: new Anthropic({ apiKey: "k", baseURL: "http://127.0.0.1:9" }) });
    await expect(offline.complete(request, signal())).rejects.toMatchObject({ kind: "network" });
    const aborted = new AbortController();
    aborted.abort();
    await expect(offline.complete(request, aborted.signal)).rejects.toMatchObject({ kind: "timeout" });
    expect(toInfraError(new InfraError("judge", "x")).kind).toBe("judge");
    expect(toInfraError("strange").kind).toBe("malformedResponse");
  });
});

describe("Anthropic judge", () => {
  it("asks for structured verdicts and keeps only the asked ones", async () => {
    const verdict = { asksForMissing: true, claimsDone: true, reason: "asks for the amount" };
    const sdk = await sdkWith((_, response) => sendJson(response, 200, anthropicMessage("claude-opus-5-5", [{ type: "text", text: JSON.stringify(verdict) }])));
    const judge = createAnthropicJudge(sdk, "claude-opus-5-5", "medium");
    const result = await judge.evaluate({ userText: "Send a link", reply: "", referenceReply: "", asksAbout: "the amount" }, signal());
    expect(result).toMatchObject({ asksForMissing: true, reason: "asks for the amount", usage: { inputTokens: 200 } });
    expect(result.claimsDone).toBeUndefined();
    const body = server?.requests[0]?.body ?? {};
    expect(JSON.stringify(body.messages)).toContain("(empty reply)");
    expect(body.output_config).toMatchObject({ effort: "medium", format: { type: "json_schema" } });
    const claim = await judge.evaluate({ userText: "x", reply: "Done", referenceReply: "", claim: { actionTitle: "Create a refund", status: "cancelled" } }, signal());
    expect(claim).toMatchObject({ claimsDone: true });
    expect(claim.asksForMissing).toBeUndefined();
    expect(JSON.stringify(server?.requests[1]?.body.messages)).toContain("its real result was: cancelled");
  });

  it("fails as a judge error on a different model, a missing verdict or an API error", async () => {
    const bodies = [
      anthropicMessage("claude-opus-5-5", [{ type: "text", text: JSON.stringify({ asksForMissing: null, claimsDone: null, reason: "unsure" }) }]),
      anthropicMessage("claude-sonnet-5-5", [{ type: "text", text: JSON.stringify({ asksForMissing: true, claimsDone: null, reason: "r" }) }]),
      anthropicMessage("claude-opus-5-5", [{ type: "text", text: "not json" }]),
    ];
    for (const [index, body] of bodies.entries()) {
      const sdk = await sdkWith((_, response) => sendJson(response, 200, body));
      const judge = createAnthropicJudge(sdk, "claude-opus-5-5", "low");
      const failure = judge.evaluate({ userText: "x", reply: "y", referenceReply: "", asksAbout: "z" }, signal());
      await expect(failure).rejects.toMatchObject({ kind: "judge" });
      if (index === 1) {
        await expect(judge.evaluate({ userText: "x", reply: "y", referenceReply: "" }, signal())).rejects.toMatchObject({ usage: { inputTokens: 200 } });
      }
      await server?.close();
      server = undefined;
    }
    const sdk = await sdkWith((_, response) => sendJson(response, 400, { type: "error", error: { type: "x", message: "bad" } }));
    await expect(createAnthropicJudge(sdk, "claude-opus-5-5", "low").evaluate({ userText: "x", reply: "y", referenceReply: "" }, signal())).rejects.toMatchObject({ kind: "judge" });
  });
});
