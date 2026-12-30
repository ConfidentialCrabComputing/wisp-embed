import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationEvent } from "../src/turnStream.js";
import { channelError } from "./helpers/fakeEnclave.js";
import { advance } from "./helpers/realTime.js";
import { entry, json, record, scripted, sentMessageID, sse, started, storedCall } from "./helpers/scripted.js";
import { outer } from "./helpers/sealedFetch.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const refused = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });
const rejected = () => outer(channelError("unknown_channel"));
const dropped = () => {
  throw new TypeError("connection reset");
};
const cutBeforeFin = () => new Response(new ReadableStream({ pull: (controller) => controller.error(new Error("reset")) }), { headers: { "content-type": "text/event-stream" } });
const brokenMidRun = () => {
  let pulls = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      if (pulls > 1) {
        controller.error(new Error("dropped"));
        return;
      }
      controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1"}\n\n'));
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
};
const empty = () => json(record([]));
const stored = (text: string, index = 0) => () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(index) }), entry(2, "t1", { kind: "assistantMessage", text, messageID: sentMessageID(index) })]));
const running = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) })], sentMessageID(0)));
const posts = (urls: string[]) => urls.filter((url) => url.startsWith("POST")).length;
const reads = (urls: string[]) => urls.filter((url) => url.startsWith("GET")).length;
const sentIDs = (count: number) => Array.from({ length: count }, (_unused, index) => sentMessageID(index));
const sent = (bodies: string[]) => bodies.filter((body) => body !== "").map((body) => JSON.parse(body) as { contextualUpdates?: string[] });

afterEach(() => {
  vi.useRealTimers();
});

describe("a rejected Turn", () => {
  it("is sent exactly twice under one message id when both sends are rejected, with one completed read between, and ends requestRejected", async () => {
    const { conversation, urls } = scripted([rejected, empty, rejected]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "requestRejected", endedBy: "transport" });
    expect([posts(urls), reads(urls), new Set(sentIDs(2)).size]).toEqual([2, 1, 1]);
  });

  it("is sent again once when the read does not show it, and answers with that send", async () => {
    const { conversation, urls } = scripted([rejected, empty, () => sse([started("t1"), ...completed("Hello")])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    expect([posts(urls), sentMessageID(0) === sentMessageID(1)]).toEqual([2, true]);
  });

  it("is not sent again when the read shows it, and answers what it stored", async () => {
    const { conversation, urls } = scripted([() => outer(channelError("counter_too_old")), stored("Stored")]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Stored" });
    expect(posts(urls)).toBe(1);
  });

  it.each([
    ["a sealed 500", refused(500, "storedDataIntegrity")],
    ["a sealed 404 of a Conversation it does not create", refused(404, "conversationNotFound")],
    ["a lost read", dropped],
  ])("is not sent again after %s, and ends requestRejected", async (_name, read) => {
    const { conversation, urls } = scripted([rejected, read]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "requestRejected", endedBy: "transport" });
    expect(posts(urls)).toBe(1);
  });

  it("creating its Conversation, takes a sealed 404 read as a completed read without it and is sent once more, still creating", async () => {
    const { client, bodies, urls } = scripted([rejected, refused(404, "conversationNotFound"), () => sse([started("t1"), ...completed("Hello")])]);
    expect(await client.startConversation().sendMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    expect([posts(urls), sentMessageID(0) === sentMessageID(1)]).toEqual([2, true]);
    expect(bodies.filter((body) => body !== "").map((body) => (JSON.parse(body) as { createsConversation?: boolean }).createsConversation)).toEqual([true, true]);
  });

  it("whose second send is lost makes one read and is never sent a third time", async () => {
    const { conversation, urls } = scripted([rejected, empty, dropped, empty]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "responseLost", endedBy: "transport" });
    expect([posts(urls), reads(urls)]).toEqual([2, 2]);
  });
});

describe("a Turn whose answer was lost", () => {
  it.each([
    ["a dropped connection", dropped, "responseLost"],
    ["a replayed counter", () => outer(channelError("counter_replayed")), "responseLost"],
    ["an HTML 200", () => outer(new Response("<html></html>", { headers: { "content-type": "text/html" } })), "streamBroken"],
    ["a stream cut before FIN", cutBeforeFin, "streamBroken"],
  ])("after %s, is never sent again, and one read that does not show it gives the original failure", async (_name, answer, reason) => {
    const { conversation, urls } = scripted([answer, empty]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason, endedBy: "transport" });
    expect([posts(urls), reads(urls)]).toEqual([1, 1]);
  });

  it("gives the original failure after a read that does not complete, a creating Turn's 404 included, with no further read", async () => {
    const lost = scripted([dropped, refused(500, "storedDataIntegrity")]);
    expect(await lost.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "responseLost", endedBy: "transport" });
    expect(reads(lost.urls)).toBe(1);
    const creating = scripted([cutBeforeFin, refused(404, "conversationNotFound")]);
    expect(await creating.client.startConversation().sendMessage("Hi")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport" });
    expect([posts(creating.urls), reads(creating.urls)]).toEqual([1, 1]);
  });

  it("answers what a read shows it stored: its answer, its failure with the partial text, or interrupted when nothing followed its opening", async () => {
    expect(await scripted([dropped, stored("Stored")]).conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Stored" });
    const failed = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "turnFailed", reason: "modelFailed", partialText: "Half", messageID: sentMessageID(0) })]));
    expect(await scripted([dropped, failed]).conversation.sendMessage("Hi")).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", partialText: "Half" });
    const detailed = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "turnFailed", reason: "modelFailed", detail: "outputTokenLimit", messageID: sentMessageID(0) })]));
    expect(await scripted([dropped, detailed]).conversation.sendMessage("Hi")).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "outputTokenLimit" });
    const opened = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) })]));
    expect(await scripted([dropped, opened]).conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "interrupted", endedBy: "service" });
  });

  it("shows an ended Turn with what it stored while another Turn runs on the Conversation", async () => {
    const elsewhere = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "assistantMessage", text: "Mine", messageID: sentMessageID(0) })], "00000000-0000-4000-8000-0000000000bb"));
    const events: ConversationEvent[] = [];
    expect(await scripted([dropped, elsewhere]).conversation.sendMessage("Hi", { onEvent: (event) => events.push(event) })).toEqual({ status: "completed", text: "Mine" });
    expect(events.map((event) => event.kind)).toEqual(["turn.sending"]);
  });

  it("whose stream broke mid-run is reported unfinished once, read again every two seconds while running, then answered from storage, never sent again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { conversation, urls } = scripted([brokenMidRun, running, running, stored("Late")]);
    const events: string[] = [];
    const pending = conversation.sendMessage("Hi", { onEvent: (event) => events.push(event.kind) });
    await advance(100);
    expect([reads(urls), events]).toEqual([1, ["turn.sending", "turn.started", "turn.unfinished"]]);
    await advance(1_800);
    expect(reads(urls)).toBe(1);
    await advance(300);
    expect(reads(urls)).toBe(2);
    await advance(2_100);
    expect(await pending).toEqual({ status: "completed", text: "Late" });
    expect([posts(urls), reads(urls), events]).toEqual([1, 3, ["turn.sending", "turn.started", "turn.unfinished"]]);
  });

  it("never sends a new Turn when a wait read, not the Turn, is answered tokenExpired", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { conversation, urls } = scripted([brokenMidRun, running, refused(401, "tokenExpired"), refused(401, "tokenExpired")]);
    const pending = conversation.sendMessage("Hi");
    await advance(2_200);
    expect(await pending).toMatchObject({ status: "failed" });
    expect(posts(urls)).toBe(1);
  });

  it("ends the wait with the error of a read that does not complete, and stops when the caller aborts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const deleted = scripted([dropped, running, refused(404, "conversationNotFound")]);
    const pending = deleted.conversation.sendMessage("Hi");
    await advance(2_100);
    expect(await pending).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 404, code: "conversationNotFound" });
    const controller = new AbortController();
    const waiting = scripted([dropped, running]);
    const stopped = waiting.conversation.sendMessage("Hi", { signal: controller.signal });
    await advance(100);
    controller.abort();
    expect(await stopped).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(posts(waiting.urls)).toBe(1);
  });

  it("ends the wait responseLost, not aborted, when a wait read passes its time while the page aborted nothing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const timeouts: AbortController[] = [];
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      timeouts.push(controller);
      return controller.signal;
    });
    const hanging = () => new Promise<Response>(() => undefined);
    try {
      const { conversation, urls } = scripted([dropped, running, hanging]);
      const pending = conversation.sendMessage("Hi");
      await advance(2_100);
      expect(reads(urls)).toBe(2);
      timeouts.at(-1)?.abort(new DOMException("The read passed its time", "TimeoutError"));
      expect(await pending).toEqual({ status: "failed", reason: "responseLost", endedBy: "transport" });
    } finally {
      timeout.mockRestore();
    }
  });

  it("stops the wait when the client closes, without another read or send", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const waiting = scripted([dropped, running]);
    const pending = waiting.conversation.sendMessage("Hi");
    await advance(100);
    waiting.client.close();
    expect(await pending).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    await advance(4_000);
    expect([posts(waiting.urls), reads(waiting.urls)]).toEqual([1, 1]);
  });

  it("creating its Conversation, stays creating while named running on an absent one, and is interrupted once a 404 ends the wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const runningAlone = () => json(record([], sentMessageID(0)));
    const { client, bodies } = scripted([dropped, runningAlone, refused(404, "conversationNotFound"), () => sse([started("t2"), ...completed("Fresh")])]);
    const conversation = client.startConversation();
    const pending = conversation.sendMessage("Hi");
    await advance(2_100);
    expect(await pending).toEqual({ status: "failed", reason: "interrupted", endedBy: "service" });
    expect(await conversation.sendMessage("Again")).toEqual({ status: "completed", text: "Fresh" });
    expect(bodies.filter((body) => body !== "").map((body) => (JSON.parse(body) as { createsConversation?: boolean }).createsConversation)).toEqual([true, true]);
  });
});

describe("a Turn's other answers", () => {
  it("keeps the text streamed before a live failure as partial text, with the failure's detail", async () => {
    const { conversation } = scripted([() => sse([started("t1"), { kind: "text.delta", text: "Par" }, { kind: "turn.failed", failure: { reason: "modelFailed" } }])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service", partialText: "Par" });
    const stalled = scripted([() => sse([started("t1"), { kind: "text.delta", text: "Par" }, { kind: "turn.failed", failure: { reason: "modelFailed", detail: "stalled" } }])]);
    expect(await stalled.conversation.sendMessage("Hi")).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "stalled", partialText: "Par" });
  });

  it.each([
    ["busy", () => outer(channelError("busy", { "retry-after": "600" })), "busy"],
    ["too large", () => outer(channelError("too_large")), "tooLarge"],
  ])("reports %s without a read or another send, a busy retry time capped at a minute", async (_name, answer, reason) => {
    const { conversation, urls } = scripted([answer]);
    const before = Date.now();
    const outcome = await conversation.sendMessage("Hi");
    expect(outcome).toMatchObject({ status: "failed", reason });
    if (outcome.status === "failed" && outcome.retryAt !== undefined) {
      expect(Date.parse(outcome.retryAt) - before).toBeLessThanOrEqual(61_000);
    }
    expect([posts(urls), reads(urls)]).toEqual([1, 0]);
  });

  it("after tokenExpired, sends a new Turn with a new message id and the fresh token, only once", async () => {
    const tokens = vi.fn(async () => ({ token: `wst_${tokens.mock.calls.length}`, expiresIn: 900 }));
    const renewed = scripted([refused(401, "tokenExpired"), () => sse([started("t1"), ...completed("Hello")])], tokens);
    expect(await renewed.conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    expect([posts(renewed.urls), sentMessageID(0) === sentMessageID(1), tokens.mock.calls.length]).toEqual([2, false, 2]);
    const again = scripted([refused(401, "tokenExpired"), refused(401, "tokenExpired")]);
    expect(await again.conversation.sendMessage("Hi")).toMatchObject({ status: "failed", httpStatus: 401, code: "tokenExpired" });
    expect(posts(again.urls)).toBe(2);
  });

  it("closes a stale round and sends the refused message again as new Turns, each with its own message id", async () => {
    const stale = () => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Before" }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const { conversation, urls } = scripted([refused(409, "toolResultsRequired"), stale, () => sse([started("t1"), ...completed("Closed")]), () => sse([started("t2"), ...completed("Hello")])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    expect([posts(urls), new Set(sentIDs(3)).size]).toEqual([3, 3]);
  });

  it("sends the refused message after recovery shows its closing results Turn completed", async () => {
    const stale = () => json(record([entry(1, "t0", { kind: "endUserMessage", text: "Before" }), entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const closed = () => json(record([
      entry(1, "t0", { kind: "endUserMessage", text: "Before" }),
      entry(2, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true }),
      entry(3, "t0", { kind: "assistantMessage", text: "Closed", messageID: sentMessageID(1) }),
    ]));
    const { conversation, urls } = scripted([refused(409, "toolResultsRequired"), stale, dropped, closed, () => sse([started("t2"), ...completed("Hello")])]);
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello" });
    expect([posts(urls), new Set(sentIDs(3)).size]).toEqual([3, 3]);
  });

  it("drops Contextual Updates once a recovery read shows the opening entry, even when its wait fails", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { client, bodies } = scripted([dropped, running, refused(500, "storedDataIntegrity"), () => sse([started("t2"), ...completed("Again")])]);
    const conversation = client.startConversation({ contextualUpdates: ["a"] });
    const pending = conversation.sendMessage("Hi");
    await advance(2_100);
    expect(await pending).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 500, code: "storedDataIntegrity" });
    expect(await conversation.sendMessage("Again")).toEqual({ status: "completed", text: "Again" });
    expect(sent(bodies).map((body) => body.contextualUpdates)).toEqual([["a"], undefined]);
  });
});

describe("a message with documents", () => {
  it.each([
    ["a dropped response", dropped],
    ["a stream cut before its first event", cutBeforeFin],
  ])("marks them sent when a read recovers the Turn after %s", async (_name, lost) => {
    const { conversation, urls } = scripted([lost, stored("Stored")]);
    const description = { documentID: "00000000-0000-4000-8000-0000000000d1", name: "notes.txt", mediaType: "text/plain" as const, byteLength: 5, characters: 5, readable: true };
    const notes = { conversationID: "c", file: new Blob(["notes"]), documentID: description.documentID, description, sent: false };
    expect(await conversation.sendMessage("Hi", { documents: [notes] })).toEqual({ status: "completed", text: "Stored" });
    expect(posts(urls)).toBe(1);
    expect(notes.sent).toBe(true);
  });
});
