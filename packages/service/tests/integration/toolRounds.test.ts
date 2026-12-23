import { randomUUID } from "node:crypto";
import { conversationPath } from "@usewisp/embed-protocol/conversation";
import { resultBytesPerCall, toolResultCutNote } from "@usewisp/embed-protocol/toolResult";
import { turnPath } from "@usewisp/embed-protocol/turn";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, testDocument } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import { databaseURL, modelRequests, postTurn, rawFrames, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { answering, clientTools, requestBodies, textReply, toolCallReply, toolContents, transcript } from "../helpers/tools.js";
import type { ScriptedCall } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
const twoCalls: ScriptedCall[] = [
  { callID: "a", name: "getBalance", parts: ['{"currency":"EUR"}'] },
  { callID: "b", name: "refund", parts: ["{}"] },
];

beforeEach(async () => {
  stack = await startStack();
  await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ clientTools }) });
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function path(): string {
  return turnPath(stack.assistant.assistantID, stack.conversation.conversationID);
}

function post(body: unknown, serviceURL = stack.service.url, token?: string): Promise<{ status: number; frames: ReturnType<typeof rawFrames>; error?: string }> {
  return postText(JSON.stringify(body), serviceURL, token);
}

async function postText(body: string, serviceURL = stack.service.url, token?: string): Promise<{ status: number; frames: ReturnType<typeof rawFrames>; error?: string }> {
  const response = await postTurn(serviceURL, path(), body, token ?? (await stack.token()));
  const text = await response.text();
  if (response.status !== 200) {
    return { status: response.status, frames: [], error: (JSON.parse(text) as { error: string }).error };
  }
  return { status: 200, frames: rawFrames(text) };
}

async function openRound(calls = twoCalls): Promise<string> {
  stack.fake.set({ responder: answering(calls) });
  const { frames } = await post({ message: { text: "Do it" }, createsConversation: true });
  expect(frames.map((frame) => frame.event.kind)).toEqual(["turn.started", ...calls.map(() => "tool.call"), "turn.toolResultsRequired"]);
  expect(frames.at(-1)?.event).toMatchObject({ timings: { providerID: "fake-a", waitMs: expect.any(Number), firstTokenMs: expect.any(Number) } });
  return (frames[0]?.event as unknown as { turnID: string }).turnID;
}

function results(turnID: string, callIDs: string[]): unknown {
  return { toolResults: { turnID, results: callIDs.map((callID) => ({ callID, outcome: { status: "ok", result: callID } })) } };
}

async function snapshot(): Promise<unknown> {
  const conversation = await database.query("SELECT last_message_at, title FROM conversations WHERE conversation_id = $1", [stack.conversation.conversationID]);
  const entries = await database.query("SELECT sequence, content FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) ORDER BY sequence", [stack.conversation.conversationID]);
  return [conversation.rows, entries.rows];
}

describe("a results Turn", () => {
  it("is refused whole, storing nothing, unless it answers each call of the open round exactly once", async () => {
    const turnID = await openRound();
    const before = await snapshot();
    const refusals = [
      results(turnID, ["a"]),
      results(turnID, ["a", "b", "c"]),
      results(turnID, ["a", "a"]),
      results(turnID, ["a", "x"]),
      results("00000000-0000-4000-8000-000000000000", ["a", "b"]),
    ];
    for (const body of refusals) {
      expect(await post(body)).toEqual({ status: 409, frames: [], error: "toolResultsMismatch" });
    }
    expect(await post({ message: { text: "Something else" } })).toEqual({ status: 409, frames: [], error: "toolResultsRequired" });
    expect(await snapshot()).toEqual(before);
    const accepted = await post(results(turnID, ["b", "a"]));
    expect(accepted.frames.at(-1)?.event.kind).toBe("turn.completed");
    expect(toolContents(requestBodies(stack.fake)[1])).toEqual(['{"status":"ok","result":"a"}', '{"status":"ok","result":"b"}']);
    expect(await post(results(turnID, ["a", "b"]))).toEqual({ status: 409, frames: [], error: "toolResultsMismatch" });
    expect(await post({ toolResults: { turnID, results: [] } })).toMatchObject({ status: 400 });
    // Written as text: JSON.stringify recurses and overflows the stack at this depth on some platforms, before anything is sent.
    const deep = `${"[".repeat(5_000)}"bottom"${"]".repeat(5_000)}`;
    const nested = JSON.stringify({ messageID: randomUUID(), toolResults: { turnID, results: [{ callID: "a", outcome: { status: "ok", result: "DEEP" } }] } }).replace('"DEEP"', deep);
    expect(await postText(nested)).toMatchObject({ status: 400 });
    expect(await post({ message: { text: "x" }, toolResults: { turnID, results: [] } })).toMatchObject({ status: 400 });
  });

  it("marks the open round outstanding in history until its results are stored", async () => {
    const turnID = await openRound();
    const read = async () => (await call<{ entries: { kind: string; outstanding?: boolean }[] }>(stack.service.url, "GET", conversationPath(stack.assistant.assistantID, stack.conversation.conversationID), { key: await stack.token() })).body.entries;
    expect((await read()).map((entry) => [entry.kind, entry.outstanding])).toEqual([
      ["endUserMessage", undefined],
      ["toolCalls", true],
    ]);
    await post(results(turnID, ["a", "b"]));
    expect((await read()).map((entry) => [entry.kind, entry.outstanding])).toEqual([
      ["endUserMessage", undefined],
      ["toolCalls", false],
      ["toolResults", undefined],
      ["assistantMessage", undefined],
    ]);
  });

  it("is accepted after the service that ended the round was stopped and another one started", async () => {
    const fakes = [await startFakeProxy(), await startFakeProxy()];
    for (const fake of fakes) {
      fake.set({ responder: answering(twoCalls) });
    }
    const [before, after] = fakes;
    const first = await startTestService(serviceConfig(before ?? stack.fake), () => undefined);
    const opened = await post({ message: { text: "Do it" }, createsConversation: true }, first.url);
    await first.close();
    const second = await startTestService(serviceConfig(after ?? stack.fake), () => undefined);
    try {
      const turnID = (opened.frames[0]?.event as unknown as { turnID: string }).turnID;
      expect(opened.frames.at(-1)?.event.kind).toBe("turn.toolResultsRequired");
      const accepted = await post(results(turnID, ["a", "b"]), second.url);
      expect(accepted.frames.map((frame) => frame.event.kind)).toEqual(["turn.started", "text.delta", "turn.completed"]);
      expect(toolContents(requestBodies(after ?? stack.fake)[0])).toEqual(['{"status":"ok","result":"a"}', '{"status":"ok","result":"b"}']);
    } finally {
      await second.close();
      for (const fake of fakes) {
        await fake.close();
      }
    }
  });

  it("refuses the results of an earlier round whose call ids the open round reuses, storing nothing", async () => {
    const firstTurnID = await openRound();
    stack.fake.set({ responder: () => toolCallReply(twoCalls) });
    const second = await post(results(firstTurnID, ["a", "b"]));
    expect(second.frames.map((frame) => frame.event.kind)).toEqual(["turn.started", "tool.call", "tool.call", "turn.toolResultsRequired"]);
    const secondTurnID = (second.frames[0]?.event as unknown as { turnID: string }).turnID;
    expect(secondTurnID).not.toBe(firstTurnID);
    const before = await snapshot();
    expect(await post(results(firstTurnID, ["a", "b"]))).toEqual({ status: 409, frames: [], error: "toolResultsMismatch" });
    expect(await snapshot()).toEqual(before);
    stack.fake.set({ responder: () => textReply("Done") });
    expect((await post(results(secondTurnID, ["a", "b"]))).frames.at(-1)?.event.kind).toBe("turn.completed");
  });

  it("lets one of two simultaneous identical results in, with one model call", async () => {
    const turnID = await openRound();
    stack.fake.set({ frameDelayMs: 30 });
    const both = await Promise.all([post(results(turnID, ["a", "b"])), post(results(turnID, ["a", "b"]))]);
    expect(both.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect(modelRequests(stack.fake)).toHaveLength(2);
  });

  it("keeps a stored round and its results in later requests when the Turn after them failed", async () => {
    const turnID = await openRound();
    stack.fake.set({ scenario: "unavailable" });
    expect((await post(results(turnID, ["a", "b"]))).frames.at(-1)?.event).toMatchObject({ kind: "turn.failed", failure: { reason: "modelUnavailable" } });
    stack.fake.set({ scenario: "reply", responder: () => textReply("Fine") });
    expect((await post({ message: { text: "And now?" } })).frames.at(-1)?.event.kind).toBe("turn.completed");
    const last = requestBodies(stack.fake).at(-1);
    expect(transcript(last).slice(-4).map((message) => message.role)).toEqual(["assistant", "tool", "tool", "user"]);
  });

  it("refuses a copy of results while the Turn they opened runs, storing nothing, and lets the next message in once it ends", async () => {
    const turnID = await openRound();
    stack.fake.set({ frameDelayMs: 80, responder: () => textReply(...Array.from({ length: 25 }, () => "slowly ")) });
    const slow = post(results(turnID, ["a", "b"]));
    await vi.waitFor(() => expect(modelRequests(stack.fake)).toHaveLength(2));
    const before = await snapshot();
    expect(await post(results(turnID, ["a", "b"]))).toEqual({ status: 409, frames: [], error: "turnInProgress" });
    expect(await snapshot()).toEqual(before);
    expect((await slow).frames.at(-1)?.event.kind).toBe("turn.completed");
    stack.fake.set({ frameDelayMs: 0, responder: () => textReply("Next answer") });
    expect((await post({ message: { text: "Next" } })).frames.at(-1)?.event.kind).toBe("turn.completed");
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "assistantMessage", "endUserMessage", "assistantMessage"]);
  });
});

describe("the model's tool calls", () => {
  it("stop after 8 rounds for one message: the next request forbids tools and the answer is text", async () => {
    stack.fake.set({
      responder: (request) => {
        if (request.tool_choice === "none") {
          return textReply("Enough");
        }
        return toolCallReply([{ callID: "loop", name: "getBalance", parts: ['{"currency":"EUR"}'] }]);
      },
    });
    stack.client.registerTool("getBalance", () => 1);
    expect(await stack.conversation.sendMessage("Loop")).toEqual({ status: "completed", text: "Enough" });
    expect(requestBodies(stack.fake).map((request) => request.tool_choice ?? "auto")).toEqual([...Array.from({ length: 8 }, () => "auto"), "none"]);
    expect(await stack.conversation.sendMessage("Again")).toEqual({ status: "completed", text: "Enough" });
    expect(requestBodies(stack.fake).at(-2)?.tool_choice).toBeUndefined();
  });

  it("count with a stop finish, as some servers send, but never with a length finish, and a tool_calls finish needs a call", async () => {
    const handler = vi.fn(() => "ran");
    stack.client.registerTool("getBalance", handler);
    stack.fake.set({ responder: () => toolCallReply([{ callID: "x", name: "getBalance", parts: ['{"currency":"EUR"}'] }], "length") });
    expect(await stack.conversation.sendMessage("Cut")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    expect(handler).not.toHaveBeenCalled();
    stack.fake.set({ responder: () => toolCallReply([], "tool_calls", "Calling nothing") });
    expect(await stack.conversation.sendMessage("Empty round")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "streamIncomplete" });
    const half = JSON.stringify({ currency: "x".repeat(600_000) });
    stack.fake.set({ responder: () => toolCallReply([{ callID: "big", name: "getBalance", parts: [half.slice(0, 300_000), half.slice(300_000)] }], "tool_calls", "y".repeat(500_000)) });
    expect(await stack.conversation.sendMessage("Too much")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "answerTooLong" });
    stack.fake.set({
      responder: (request) => {
        if (request.messages.at(-1)?.role === "tool") {
          return textReply("Done");
        }
        return toolCallReply([{ callID: "x", name: "getBalance", parts: ['{"currency":"EUR"}'] }], "stop");
      },
    });
    expect(await stack.conversation.sendMessage("Stop finish")).toEqual({ status: "completed", text: "Done" });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([16, 17, 37, 64])("of %i streamed calls reach this SDK whole, run each handler once and are answered in call order", async (count) => {
    const calls = Array.from({ length: count }, (_, index) => ({ callID: `c${index}`, name: "getBalance", parts: ['{"currency":', `"C${index}"}`] }));
    stack.fake.set({ responder: answering(calls) });
    const handled: string[] = [];
    stack.client.registerTool("getBalance", (args) => {
      handled.push(String(args.currency));
      return { currency: args.currency };
    });
    const events: string[] = [];
    expect(await stack.conversation.sendMessage("Every account", { onEvent: (event) => events.push(event.kind) })).toMatchObject({ status: "completed" });
    expect([events.filter((kind) => kind === "tool.call").length, [...handled].sort()]).toEqual([count, calls.map((_, index) => `C${index}`).sort()]);
    const { entries } = await stack.conversation.read();
    const stored = entries.find((entry) => entry.kind === "toolResults");
    expect(stored?.kind === "toolResults" && stored.results.map((result) => [result.callID, result.outcome])).toEqual(calls.map((call, index) => [call.callID, { status: "ok", result: { currency: `C${index}` } }]));
    expect(toolContents(requestBodies(stack.fake).at(-1))).toHaveLength(count);
  });

  it("of 64 calls whose arguments fill the 1 MB answer reach this SDK whole, run every handler and store every result", async () => {
    const written = (index: number, fill: number) => Buffer.byteLength(`c${index}getBalance${JSON.stringify({ currency: `${"x".repeat(fill)}${index}` })}`);
    const fill = Math.floor((1024 * 1024 - Array.from({ length: 64 }, (_, index) => written(index, 0)).reduce((total, bytes) => total + bytes, 0)) / 64);
    const calls = Array.from({ length: 64 }, (_, index) => ({ callID: `c${index}`, name: "getBalance", parts: ['{"currency":"', "x".repeat(fill), `${index}"}`] }));
    stack.fake.set({ responder: answering(calls) });
    const handled: string[] = [];
    stack.client.registerTool("getBalance", (args) => {
      handled.push(String(args.currency).slice(fill));
      return "ok";
    });
    await stack.conversation.sendMessage("Every account");
    expect(handled.sort()).toEqual(calls.map((_, index) => String(index)).sort());
    const stored = (await stack.conversation.read()).entries.find((entry) => entry.kind === "toolResults");
    expect(stored?.kind === "toolResults" && stored.results.length).toBe(64);
  });

  it("fail the whole round before any call reaches the browser for a 65th call or a malformed round, each with its own detail", async () => {
    const handler = vi.fn(() => "ran");
    stack.client.registerTool("getBalance", handler);
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ callID: `c${index}`, name: "getBalance", parts: ['{"currency":', '"EUR"}'] }));
    stack.fake.set({ responder: () => toolCallReply(many(65), "tool_calls", "Checking") });
    const events: string[] = [];
    expect(await stack.conversation.sendMessage("Many", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "tooManyToolCalls", partialText: "Checking" });
    stack.fake.set({ responder: () => toolCallReply([{ callID: "same", name: "getBalance", parts: ["{}"] }, { callID: "same", name: "getBalance", parts: ["{}"] }]) });
    expect(await stack.conversation.sendMessage("Twice", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "toolCallsInvalid" });
    stack.fake.set({ responder: () => toolCallReply([...many(63), { callID: "c0", name: "getBalance", parts: ["{}"] }]) });
    expect(await stack.conversation.sendMessage("Last repeats", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "toolCallsInvalid" });
    expect([handler.mock.calls.length, events.includes("tool.call")]).toEqual([0, false]);
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind === "turnFailed" && entry.detail).filter(Boolean)).toEqual(["tooManyToolCalls", "toolCallsInvalid", "toolCallsInvalid"]);
    expect(entries.some((entry) => entry.kind === "toolCalls")).toBe(false);
  });

  it("hold the declared number of calls, at most 64, and 16 for a client that declares nothing, as an older SDK that runs every handler at once", async () => {
    let count = 17;
    const callIDs = () => Array.from({ length: count }, (_, index) => `c${index}`);
    stack.fake.set({
      responder: (request) => {
        if (request.messages.at(-1)?.role === "tool") {
          return textReply("Done");
        }
        return toolCallReply(callIDs().map((callID) => ({ callID, name: "getBalance", parts: ['{"currency":"EUR"}'] })));
      },
    });
    const kinds = async (calls: number, headers: Record<string, string>, createsConversation?: true) => {
      count = calls;
      const response = await postTurn(stack.service.url, path(), JSON.stringify({ message: { text: "Many" }, createsConversation }), await stack.token(), headers);
      const frames = rawFrames(await response.text());
      const ended = frames.at(-1)?.event.kind;
      if (ended === "turn.toolResultsRequired") {
        const turnID = (frames[0]?.event as unknown as { turnID: string }).turnID;
        expect((await post(results(turnID, callIDs()))).frames.at(-1)?.event.kind).toBe("turn.completed");
      }
      return [frames.filter((frame) => frame.event.kind === "tool.call").length, ended];
    };
    const refused = [0, "turn.failed"];
    expect(await kinds(17, {}, true)).toEqual(refused);
    for (const declared of ["15", "64junk", "64, 64", "-64", "6.4e1"]) {
      expect([declared, await kinds(17, { "x-wisp-max-calls-per-round": declared })]).toEqual([declared, refused]);
    }
    expect(await kinds(16, { "x-wisp-max-calls-per-round": "15" })).toEqual([16, "turn.toolResultsRequired"]);
    expect(await kinds(33, { "x-wisp-max-calls-per-round": "32" })).toEqual(refused);
    expect(await kinds(32, { "x-wisp-max-calls-per-round": "32" })).toEqual([32, "turn.toolResultsRequired"]);
    expect(await kinds(65, { "x-wisp-max-calls-per-round": "1000000" })).toEqual(refused);
    expect(await kinds(64, { "x-wisp-max-calls-per-round": "1000000" })).toEqual([64, "turn.toolResultsRequired"]);
  });

  it("cut each of 64 long results to 8 KB, store them, and fail the Turn contextTooLong without calling the model again when they still do not fit", async () => {
    const calls = Array.from({ length: 64 }, (_, index) => ({ callID: `c${index}`, name: "getBalance", parts: [`{"currency":"C${index}"}`] }));
    stack.fake.set({ responder: answering(calls) });
    stack.client.registerTool("getBalance", () => "r".repeat(40_000));
    expect(await stack.conversation.sendMessage("Everything")).toEqual({ status: "failed", reason: "contextTooLong", endedBy: "service" });
    expect(modelRequests(stack.fake)).toHaveLength(1);
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "toolCalls", "toolResults", "turnFailed"]);
    const outcomes = entries[2]?.kind === "toolResults" && entries[2].results.map((result) => result.outcome);
    expect(outcomes && [...new Set(outcomes.map((outcome) => [outcome.note, Buffer.byteLength(JSON.stringify(outcome)) <= 8_192].join()))]).toEqual([`${toolResultCutNote},true`]);
  });

  it("cut the results a client sends to the round's share, as for a page that does not bound them itself", async () => {
    const callIDs = Array.from({ length: 20 }, (_, index) => `c${index}`);
    stack.fake.set({ responder: () => toolCallReply(callIDs.map((callID) => ({ callID, name: "getBalance", parts: ['{"currency":"EUR"}'] }))) });
    const opened = rawFrames(await (await postTurn(stack.service.url, path(), JSON.stringify({ message: { text: "Many" }, createsConversation: true }), await stack.token(), { "x-wisp-max-calls-per-round": "64" })).text());
    const turnID = (opened[0]?.event as unknown as { turnID: string }).turnID;
    const sent = { toolResults: { turnID, results: callIDs.map((callID) => ({ callID, outcome: { status: "ok", result: "r".repeat(32_000) } })) } };
    expect((await post(sent)).frames.at(-1)?.event).toMatchObject({ kind: "turn.failed", failure: { reason: "contextTooLong" } });
    const stored = (await stack.conversation.read()).entries.find((entry) => entry.kind === "toolResults");
    const sizes = stored?.kind === "toolResults" && stored.results.map((result) => Buffer.byteLength(JSON.stringify(result.outcome)));
    expect(sizes && [Math.max(...sizes) <= resultBytesPerCall(20), Math.min(...sizes) > resultBytesPerCall(20) - 16]).toEqual([true, true]);
  });

  it("fail an answer whose calls pass 1 MB once their arguments are written back, before any call is stored or reaches the browser", async () => {
    const handler = vi.fn(() => "ran");
    stack.client.registerTool("getBalance", handler);
    const numbers = Array.from({ length: 180_000 }, () => "1e20").join(",");
    stack.fake.set({ responder: () => toolCallReply([{ callID: "big", name: "getBalance", parts: [`{"currency":"EUR","rows":[${numbers}]}`] }]) });
    const events: string[] = [];
    expect(await stack.conversation.sendMessage("Numbers", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "answerTooLong" });
    expect([handler.mock.calls.length, events.includes("tool.call")]).toEqual([0, false]);
    expect((await stack.conversation.read()).entries.some((entry) => entry.kind === "toolCalls")).toBe(false);
  });

  it("fail the Turn, leaving no round open, when they come while tools are forbidden or the Assistant has none", async () => {
    stack.fake.set({ responder: () => toolCallReply([{ callID: "loop", name: "getBalance", parts: ['{"currency":"EUR"}'] }]) });
    stack.client.registerTool("getBalance", () => 1);
    expect(await stack.conversation.sendMessage("Loop")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "tooManyToolCalls" });
    await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument() });
    expect(await stack.conversation.sendMessage("No tools")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "toolCallsInvalid" });
    expect(requestBodies(stack.fake).at(-1)?.tools).toBeUndefined();
    stack.fake.set({ responder: () => textReply("Back") });
    expect(await stack.conversation.sendMessage("Hello")).toEqual({ status: "completed", text: "Back" });
  });
});
