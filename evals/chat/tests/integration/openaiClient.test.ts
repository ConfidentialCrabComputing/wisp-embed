import { afterEach, describe, expect, it } from "vitest";
import { createOpenAICompatibleClient } from "../../src/clients/openaiCompatible.js";
import { sendJson, sendSse, startFakeServer, textCompletion } from "../helpers/fakeServer.js";
import type { FakeServer, Handler } from "../helpers/fakeServer.js";
import { assembledRequest } from "../helpers/requests.js";

let server: FakeServer | undefined;

afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function clientWith(handler: Handler) {
  server = await startFakeServer(handler);
  return createOpenAICompatibleClient({ baseURL: `${server.url}/v1/`, model: "redpill:fixed:model-a", maxTokens: 4096, headers: { "X-Wisp-Proxy-Auth": "Bearer token" } });
}

const request = assembledRequest();

const signal = () => new AbortController().signal;

describe("OpenAI-compatible client", () => {
  it("sends the service's request body: the assembled messages unchanged, its wire tools and headers", async () => {
    const client = await clientWith((_, response) => sendSse(response, textCompletion("Hello")));
    const reply = await client.complete(request, signal());
    const recorded = server?.requests[0];
    expect(recorded?.url).toBe("/v1/chat/completions");
    expect(recorded?.headers["x-wisp-proxy-auth"]).toBe("Bearer token");
    expect(recorded?.body).toMatchObject({ model: "redpill:fixed:model-a", max_tokens: 4096, stream: true, temperature: 0, stream_options: { include_usage: true } });
    expect(recorded?.body.messages).toEqual(request.messages);
    expect(recorded?.body.tools).toEqual([{ type: "function", function: { name: "getBalance", description: "Balance", parameters: { type: "object", properties: {}, required: [], additionalProperties: false } } }]);
    expect(recorded?.body.tool_choice).toBeUndefined();
    expect(reply).toMatchObject({ text: "Hello", stopReason: "end", servedModel: "fake-model", servedProvider: "fakeprovider" });
    expect(reply.usage).toEqual({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 40 });
  });

  it("disables tools the way the service does once the tool round limit is reached", async () => {
    const client = await clientWith((_, response) => sendSse(response, textCompletion("Hello")));
    await client.complete(assembledRequest({ toolsDisabled: true }), signal());
    expect(server?.requests[0]?.body.tool_choice).toBe("none");
  });

  it("assembles fragmented and parallel tool calls, keeping unparseable arguments raw", async () => {
    const client = await clientWith((_, response) =>
      sendSse(response, [
        { data: { model: "upstream", choices: [{ delta: { content: "Checking. ", tool_calls: [{ index: 1, id: "call_b", function: { name: "get", arguments: "{\"a\"" } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "getBalance", arguments: "" } }] } }] } },
        { data: { choices: [{ delta: { tool_calls: [{ index: 1, function: { name: "Customer", arguments: ":1}" } }, { index: 0, function: { arguments: "[1]" } }] } }] } },
        { data: { choices: [{ delta: {}, finish_reason: "tool_calls" }] } },
        { data: "[DONE]" },
      ]),
    );
    const reply = await client.complete(request, signal());
    expect(reply.text).toBe("Checking. ");
    expect(reply.servedModel).toBe("upstream");
    expect(reply.usage).toBeUndefined();
    expect(reply.toolCalls).toEqual([
      { callID: "call_a", name: "getBalance", arguments: {}, rawArguments: "[1]" },
      { callID: "call_b", name: "getCustomer", arguments: { a: 1 } },
    ]);
  });

  it("maps finish reasons", async () => {
    for (const [finish, expected] of [["length", "truncated"], ["content_filter", "refusal"], ["weird", "other"]]) {
      const client = await clientWith((_, response) => sendSse(response, [{ data: { choices: [{ delta: { content: "x" }, finish_reason: finish }] } }]));
      expect((await client.complete(request, signal())).stopReason).toBe(expected);
      await server?.close();
      server = undefined;
    }
  });

  it("maps HTTP failures to retryable or terminal infrastructure errors", async () => {
    const statuses: [number, string, number | undefined][] = [[429, "rateLimited", 3000], [503, "server", undefined], [400, "request", undefined]];
    for (const [status, kind, retryAfterMs] of statuses) {
      const client = await clientWith((_, response) => sendJson(response, status, { error: "x" }, { "retry-after": "3" }));
      const failure = client.complete(request, signal());
      await expect(failure).rejects.toMatchObject({ kind });
      if (retryAfterMs) {
        await expect(client.complete(request, signal())).rejects.toMatchObject({ retryAfterMs });
      }
      await server?.close();
      server = undefined;
    }
  });

  it("rejects malformed streams", async () => {
    const bodies: { event?: string; data: unknown }[][] = [
      [{ data: "not json" }],
      [{ data: { choices: "nope" } }],
      [{ event: "metadata", data: { resolved_provider: 1 } }],
      [{ data: { choices: [{ delta: { content: "x" } }] } }],
    ];
    for (const events of bodies) {
      const client = await clientWith((_, response) => sendSse(response, events));
      await expect(client.complete(request, signal())).rejects.toMatchObject({ kind: "malformedResponse" });
      await server?.close();
      server = undefined;
    }
  });

  it("reports network failures and aborts", async () => {
    const client = createOpenAICompatibleClient({ baseURL: "http://127.0.0.1:9", model: "m", maxTokens: 10, headers: {} });
    await expect(client.complete(request, signal())).rejects.toMatchObject({ kind: "network" });
    const hanging = await clientWith((_, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(": open\n\n");
    });
    const controller = new AbortController();
    const pending = hanging.complete(request, controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toMatchObject({ kind: "timeout" });
    const aborted = new AbortController();
    aborted.abort();
    await expect(hanging.complete(request, aborted.signal)).rejects.toMatchObject({ kind: "timeout" });
  });
});
