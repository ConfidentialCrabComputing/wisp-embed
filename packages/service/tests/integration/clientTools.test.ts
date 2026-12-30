import { maxToolResultBytes, toolResultCutNote } from "@usewisp/embed-protocol/toolResult";
import type { ConversationEvent } from "@usewisp/embed-sdk/turnStream";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToolDeclined } from "@usewisp/embed-sdk/toolRound";
import { call, testDocument } from "../helpers/api.js";
import { databaseURL, startStack, unlinkClerkOrganization } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { recordQueries, sweep } from "../helpers/storage.js";
import { answering, clientTools, unframed, rawToolContents, requestBodies, textReply, toolCallReply, toolContents, transcript } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
  const saved = await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
  expect(saved.status).toBe(200);
  stack.logs.length = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

describe("a Client Tool round trip", () => {
  it("runs the registered handler and answers from its ok result, storing the call and the result", async () => {
    stack.fake.set({ responder: answering([{ callID: "call_1", name: "getBalance", parts: ['{"currency":', '"EUR"}'] }]) });
    const handler = vi.fn(async () => ({ balance: 42 }));
    stack.client.registerTool("getBalance", handler);
    const events: ConversationEvent[] = [];
    const outcome = await stack.conversation.sendMessage("What is my balance?", { onEvent: (event) => events.push(event) });
    expect(outcome).toEqual({ status: "completed", text: 'Read: {"status":"ok","result":{"balance":42}}' });
    expect(handler).toHaveBeenCalledWith({ currency: "EUR" }, { signal: expect.any(AbortSignal) });
    expect(events.map((event) => event.kind)).toEqual(["turn.sending", "turn.started", "tool.call", "turn.toolResultsRequired", "tool.results", "turn.sending", "turn.started", "text.delta", "turn.completed"]);
    expect(events[4]).toEqual({ kind: "tool.results", turnID: expect.any(String), results: [{ callID: "call_1", outcome: { status: "ok", result: { balance: 42 } } }] });
    expect(events[2]).toEqual({ seq: 2, kind: "tool.call", callID: "call_1", name: "getBalance", arguments: { currency: "EUR" }, timeoutSeconds: 30 });
    const [first, second] = requestBodies(stack.fake);
    expect(first?.tools).toEqual(clientTools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } })));
    expect(first?.tool_choice).toBeUndefined();
    expect(transcript(second).slice(-3)).toEqual([
      { role: "user", content: "What is my balance?" },
      { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "getBalance", arguments: '{"currency":"EUR"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: '{"status":"ok","result":{"balance":42}}' },
    ]);
    expect(rawToolContents(second)).toEqual([expect.stringMatching(/^\[\S+Z\]\n<third-party-content>\n\{"status":"ok","result":\{"balance":42\}\}\n<\/third-party-content>$/)]);
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage"]);
    expect(entries[1]).toMatchObject({ text: "", outstanding: false, calls: [{ callID: "call_1", name: "getBalance", arguments: { currency: "EUR" } }] });
    expect(entries[2]).toMatchObject({ results: [{ callID: "call_1", outcome: { status: "ok", result: { balance: 42 } } }] });
  });

  it("runs a round of 16 calls at most five at a time, in call order, and answers it with one results Turn in call order", async () => {
    const calls = Array.from({ length: 16 }, (_, index) => ({ callID: `c${index}`, name: "getBalance", parts: [`{"currency":"C${index}"}`] }));
    stack.fake.set({ responder: answering(calls) });
    const order: string[] = [];
    let active = 0;
    let peak = 0;
    stack.client.registerTool("getBalance", async (args) => {
      order.push(String(args.currency));
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20 + (order.length % 3) * 15));
      active -= 1;
      return { currency: args.currency };
    });
    expect(await stack.conversation.sendMessage("Check every account")).toMatchObject({ status: "completed" });
    expect([peak, order]).toEqual([5, calls.map((_, index) => `C${index}`)]);
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage"]);
    expect(entries[2]?.kind === "toolResults" && entries[2].results).toEqual(calls.map((call, index) => ({ callID: call.callID, outcome: { status: "ok", result: { currency: `C${index}` } } })));
  });

  it("sends a thrown error as an error result, its message bounded to 32 KB", async () => {
    stack.fake.set({ responder: answering([{ callID: "a", name: "refund", parts: ["{}"] }, { callID: "b", name: "createPaymentLink", parts: ['{"amount":5}'] }]) });
    stack.client.registerTool("refund", () => {
      throw new Error("The card was declined");
    });
    stack.client.registerTool("createPaymentLink", async () => {
      throw new Error("é".repeat(40_000));
    });
    await stack.conversation.sendMessage("Refund it");
    const [declined = "", long = ""] = rawToolContents(requestBodies(stack.fake)[1]);
    expect(JSON.parse(unframed(declined))).toEqual({ status: "error", message: "The card was declined" });
    expect(Buffer.byteLength(unframed(long))).toBeLessThanOrEqual(maxToolResultBytes);
    expect(JSON.parse(unframed(long))).toEqual({ status: "error", message: expect.stringMatching(/^é+$/) });
    expect(long.endsWith(`</third-party-content>\n${toolResultCutNote}`)).toBe(true);
  });

  it("runs the three calls of a round together and returns them in call order, from interleaved argument deltas", async () => {
    const calls = [
      { callID: "slow", name: "getBalance", parts: ['{"curr', 'ency":"', 'EUR"}'] },
      { callID: "fast", name: "getBalance", parts: ['{"currency"', ':"USD"}'] },
      { callID: "link", name: "createPaymentLink", parts: ['{"amount"', ":", "12.5}"] },
    ];
    stack.fake.set({ responder: answering(calls) });
    const started: string[] = [];
    let releaseAll: () => void = () => undefined;
    const allStarted = new Promise<void>((resolve) => (releaseAll = resolve));
    const handler = async (args: Record<string, unknown>) => {
      started.push(JSON.stringify(args));
      if (started.length === 3) {
        releaseAll();
      }
      await allStarted;
      if (args.currency === "EUR") {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return args;
    };
    stack.client.registerTool("getBalance", handler);
    stack.client.registerTool("createPaymentLink", handler);
    const outcome = await stack.conversation.sendMessage("Do three things");
    expect(outcome).toMatchObject({ status: "completed" });
    expect(started).toHaveLength(3);
    expect(toolContents(requestBodies(stack.fake)[1]).map((content) => JSON.parse(content) as unknown)).toEqual([
      { status: "ok", result: { currency: "EUR" } },
      { status: "ok", result: { currency: "USD" } },
      { status: "ok", result: { amount: 12.5 } },
    ]);
    expect(stack.sdkRequests).toHaveLength(2);
  });

  it("sends a refusal thrown as ToolDeclined as a declined result, framed as data and stored", async () => {
    stack.fake.set({ responder: answering([{ callID: "call_1", name: "createPaymentLink", parts: ['{"amount":12.5}'] }]) });
    stack.client.registerTool("createPaymentLink", () => {
      throw new ToolDeclined();
    });
    expect(await stack.conversation.sendMessage("Make a link for 12.50")).toMatchObject({ status: "completed" });
    const declined = { status: "declined", message: "The End User declined the confirmation card. Nothing was saved." };
    expect(toolContents(requestBodies(stack.fake)[1]).map((content) => JSON.parse(content) as unknown)).toEqual([declined]);
    const stored = (await stack.conversation.read()).entries.find((entry) => entry.kind === "toolResults");
    expect(stored).toMatchObject({ results: [{ callID: "call_1", outcome: declined }] });
  });

  it("cuts a result over 32 KB into valid UTF-8 JSON, framed as data with the service's note outside the frame, the same in history", async () => {
    stack.fake.set({ responder: answering([{ callID: "big", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    stack.client.registerTool("getBalance", () => ({ rows: Array.from({ length: 2_000 }, (_unused, index) => ({ index, note: 'Ünïcödé "quoted" 😀\u0001' })) }));
    await stack.conversation.sendMessage("Everything please");
    const [raw = ""] = rawToolContents(requestBodies(stack.fake)[1]);
    const sent = unframed(raw);
    expect(Buffer.byteLength(sent)).toBeLessThanOrEqual(maxToolResultBytes);
    expect(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(sent))).toBe(sent);
    const parsed = JSON.parse(sent) as { status: string; result: string };
    expect([parsed.status, parsed.result.startsWith('{"rows":[{"index":0')]).toEqual(["ok", true]);
    expect(raw.endsWith(`</third-party-content>\n${toolResultCutNote}`)).toBe(true);
    const { entries } = await stack.conversation.read();
    const stored = entries.find((entry) => entry.kind === "toolResults");
    const storedResult = (stored?.kind === "toolResults" && stored.results[0]?.outcome) || undefined;
    expect(storedResult).toMatchObject({ status: "ok", note: toolResultCutNote });
    expect({ ...parsed, result: parsed.result.replaceAll("\\u0001", "") }).toEqual({ status: "ok", result: (storedResult as { result: string }).result.replaceAll("\\u0001", "") });
    expect(parsed.result).not.toContain("\\u0001");
    expect((storedResult as { result: string }).result).toContain("\\u0001");
  });

  it("never runs a handler for malformed arguments, an undefined tool or an unregistered one, and tells the model why", async () => {
    stack.fake.set({
      responder: answering([
        { callID: "broken", name: "getBalance", parts: ['{"currency": EUR'] },
        { callID: "list", name: "getBalance", parts: ['["EUR"]'] },
        { callID: "removed", name: "deleteEverything", parts: ['{"everything":true}'] },
        { callID: "nobody", name: "refund", parts: ["{}"] },
      ]),
    });
    const ran = vi.fn();
    stack.client.registerTool("getBalance", ran);
    stack.client.registerTool("deleteEverything", ran);
    stack.client.registerTool("refund", ran);
    stack.client.unregisterTool("refund");
    const events: ConversationEvent[] = [];
    await stack.conversation.sendMessage("Try everything", { onEvent: (event) => events.push(event) });
    expect(ran).not.toHaveBeenCalled();
    expect(events.filter((event) => event.kind === "tool.call")).toMatchObject([
      { callID: "broken", arguments: {}, problem: "malformedArguments" },
      { callID: "list", arguments: {}, problem: "malformedArguments" },
      { callID: "removed", arguments: { everything: true }, problem: "unknownTool" },
      { callID: "nobody", arguments: {} },
    ]);
    const second = requestBodies(stack.fake)[1];
    expect(second?.messages.at(-5)?.tool_calls?.map((wire) => wire.function.arguments)).toEqual(["{}", "{}", '{"everything":true}', "{}"]);
    expect(toolContents(second).map((content) => (JSON.parse(content) as { status: string }).status)).toEqual(["error", "error", "error", "error"]);
    expect(toolContents(second)[3]).toContain("no handler is registered");
  });

  it("never runs a handler for arguments that break the tool's parameters, and lets the model correct them from the violations", async () => {
    stack.fake.set({
      responder: (request) => {
        const [latest = ""] = toolContents(request).slice(-1);
        if (request.messages.at(-1)?.role === "tool" && latest.includes("must be string")) {
          return toolCallReply([{ callID: "retry", name: "getBalance", parts: ['{"currency":"EUR"}'] }]);
        }
        if (request.messages.at(-1)?.role === "tool") {
          return textReply(`Read: ${latest}`);
        }
        return toolCallReply([{ callID: "wrong", name: "getBalance", parts: ['{"currency":5}'] }]);
      },
    });
    const handler = vi.fn((_args: Record<string, unknown>) => ({ balance: 7 }));
    stack.client.registerTool("getBalance", handler);
    const events: ConversationEvent[] = [];
    expect(await stack.conversation.sendMessage("Balance?", { onEvent: (event) => events.push(event) })).toEqual({ status: "completed", text: 'Read: {"status":"ok","result":{"balance":7}}' });
    expect(handler.mock.calls.map(([args]) => args)).toEqual([{ currency: "EUR" }]);
    expect(events.find((event) => event.kind === "tool.call")).toMatchObject({ callID: "wrong", arguments: { currency: 5 }, problem: "invalidArguments", violations: ["/currency must be string"] });
    expect(toolContents(requestBodies(stack.fake)[1])).toEqual(['{"status":"error","message":"The tool was not run: its arguments do not match its parameters. /currency must be string."}']);
    const { entries } = await stack.conversation.read();
    expect(entries[1]).toMatchObject({ kind: "toolCalls", calls: [{ problem: "invalidArguments", violations: ["/currency must be string"] }] });
  });

  it("keeps tool calls, arguments, results and their labels sealed in PostgreSQL, in its statements and out of the logs", async () => {
    const markers = { argument: "MARKER-ARGUMENT-4b1d", result: "MARKER-RESULT-91ce", preamble: "MARKER-PREAMBLE-77aa", name: "MARKER_TOOL_5e2c", property: "MARKER_PROPERTY_0c9a" };
    const labels = ["toolCalls", "toolResults", "unknownTool", "malformedArguments", "invalidArguments", "additional properties", "getBalance"];
    stack.fake.set({
      responder: (request) => {
        if (request.messages.at(-1)?.role === "tool") {
          return textReply("Done");
        }
        const calls = [
          { callID: "c", name: "getBalance", parts: [JSON.stringify({ currency: markers.argument })] },
          { callID: "d", name: markers.name, parts: ["{"] },
          { callID: "e", name: "getBalance", parts: ["{"] },
          { callID: "f", name: "refund", parts: [JSON.stringify({ [markers.property]: 1 })] },
        ];
        return toolCallReply(calls, "tool_calls", markers.preamble);
      },
    });
    stack.client.registerTool("getBalance", () => ({ value: markers.result }));
    const queries = recordQueries();
    try {
      await stack.conversation.sendMessage("Hello");
      expect(queries.hits([...Object.values(markers), ...labels])).toEqual([]);
    } finally {
      queries.restore();
    }
    expect(await sweep(database, [...Object.values(markers), ...labels])).toEqual([]);
    expect(JSON.stringify(stack.logs)).not.toMatch(/MARKER|getBalance|toolCalls/);
  });
});

function nestedArrays(levels: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < levels; level += 1) {
    value = [value];
  }
  return value;
}

describe("Client Tool definitions", () => {
  it("are refused when invalid or duplicated, and nothing changes", async () => {
    const path = `/v1/assistants/${stack.assistant.assistantID}`;
    const tool = clientTools[0] ?? {};
    const attempts: [unknown[], string[]][] = [
      [[tool, tool], ["clientTools: A tool name is listed twice"]],
      [[{ ...tool, name: "get balance" }], ["clientTools.0.name: A tool name is 1 to 64 letters, digits, underscores or dashes"]],
      [[{ ...tool, parameters: { type: "array" } }], ['clientTools.0.parameters: The parameters are a JSON Schema whose type is "object"']],
      [[{ ...tool, parameters: { type: "object", default: nestedArrays(2_000) } }], ["clientTools.0.parameters: The value is nested more than 64 levels deep"]],
      [[{ ...tool, parameters: { type: "object", properties: { x: { type: "bogus" } } } }], ["clientTools.0.parameters: The parameters are not a valid JSON Schema"]],
      [[{ ...tool, timeoutSeconds: 121 }], ["clientTools.0.timeoutSeconds: Too big: expected number to be <=120"]],
      [[{ ...tool, description: "" }], ["clientTools.0.description: Too small: expected string to have >=1 characters"]],
    ];
    for (const [tools, issues] of attempts) {
      const refused = await call<{ issues: { path: string; message: string }[] }>(stack.service.url, "PUT", path, { key: stack.key, body: testDocument({ clientTools: tools }) });
      expect([refused.status, refused.body.issues.map((issue) => `${issue.path}: ${issue.message}`)]).toEqual([400, issues]);
    }
    const tooDeep = JSON.stringify(testDocument({ clientTools: [{ ...tool, parameters: { type: "object", default: "DEEP" } }] })).replace('"DEEP"', `${"[".repeat(10_000)}1${"]".repeat(10_000)}`);
    const deepRefused = await call<{ issues: { path: string; message: string }[] }>(stack.service.url, "PUT", path, { key: stack.key, rawBody: tooDeep });
    expect([deepRefused.status, deepRefused.body.issues]).toEqual([400, [{ path: "clientTools.0.parameters", message: "The value is nested more than 64 levels deep" }]]);
    const kept = await call<{ document: { clientTools: unknown[] } }>(stack.service.url, "GET", path, { key: stack.key });
    expect(kept.body.document.clientTools).toEqual(clientTools.map((saved) => ({ timeoutSeconds: 30, ...saved })));
  });
});

describe("Client Tool results of an Organization whose Console link stops verifying", () => {
  async function holdCount(): Promise<number> {
    const { rows } = await database.query<{ count: string }>("SELECT count(*) FROM usage_holds WHERE assistant_id = $1", [stack.assistant.assistantID]);
    return Number(rows[0]?.count);
  }

  it("stores the results, then refuses with 403 organizationNotLinked, calling no model and holding nothing", async () => {
    stack.fake.set({ responder: answering([{ callID: "call_1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    stack.client.registerTool("getBalance", async () => {
      await unlinkClerkOrganization(stack.organization.organizationID);
      return { balance: 42 };
    });
    expect(await stack.conversation.sendMessage("What is my balance?")).toMatchObject({ status: "failed", reason: "refused", httpStatus: 403, code: "organizationNotLinked" });
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    expect(entries[2]).toMatchObject({ results: [{ callID: "call_1", outcome: { status: "ok", result: { balance: 42 } } }] });
    expect(requestBodies(stack.fake)).toHaveLength(1);
    expect(await holdCount()).toBe(0);
  });

  it("stores the results, then refuses with 503 organizationUnavailable when the lookup fails on every attempt", async () => {
    stack.fake.set({ responder: answering([{ callID: "call_1", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    const query = pg.Pool.prototype.query;
    let lookups = 0;
    stack.client.registerTool("getBalance", async () => {
      vi.spyOn(pg.Pool.prototype, "query").mockImplementation(function (this: pg.Pool, ...args: Parameters<pg.Pool["query"]>) {
        if (typeof args[0] === "string" && args[0].startsWith("SELECT clerk_organization_id")) {
          lookups += 1;
          return Promise.reject(new Error("database down"));
        }
        return Reflect.apply(query, this, args);
      } as pg.Pool["query"]);
      return { balance: 42 };
    });
    expect(await stack.conversation.sendMessage("What is my balance?")).toMatchObject({ status: "failed", reason: "refused", httpStatus: 503, code: "organizationUnavailable" });
    vi.restoreAllMocks();
    expect(lookups).toBe(3);
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults"]);
    expect(entries[2]).toMatchObject({ results: [{ callID: "call_1", outcome: { status: "ok", result: { balance: 42 } } }] });
    expect(requestBodies(stack.fake)).toHaveLength(1);
    expect(await holdCount()).toBe(0);
  });
});
