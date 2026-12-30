import { describe, expect, it, vi } from "vitest";
import { answerStatus, createStatusFeed } from "../src/clientStatus.js";
import { entry, json, record, scripted, sse, started, storedCall } from "./helpers/scripted.js";

const cutBeforeFin = () => new Response(new ReadableStream({ pull: (controller) => controller.error(new Error("reset")) }), { headers: { "content-type": "text/event-stream" } });
const now = Date.parse("2026-11-23T12:00:00.000Z");

describe("the client's status", () => {
  it("reads each answer: success clears, server errors and unusable channels are unavailable, a failed verification is final, refusals and aborts say nothing", () => {
    expect(answerStatus(new Response("{}"), now)).toEqual({ state: "ok" });
    expect(answerStatus(new Response("{}", { status: 503, headers: { "retry-after": "5" } }), now)).toEqual({ state: "unavailable", retryAt: "2026-11-23T12:00:05.000Z" });
    expect(answerStatus(new Response("{}", { status: 502 }), now)).toEqual({ state: "unavailable" });
    expect(answerStatus(new Response("{}", { status: 404 }), now)).toBeUndefined();
    expect(answerStatus({ failure: "busy", retryAt: now + 3_000 }, now)).toEqual({ state: "unavailable", retryAt: "2026-11-23T12:00:03.000Z" });
    expect(["channelFailed", "requestRejected", "responseLost", "streamBroken"].map((failure) => answerStatus({ failure } as Parameters<typeof answerStatus>[0], now))).toEqual(Array.from({ length: 4 }, () => ({ state: "unavailable" })));
    expect(answerStatus({ failure: "attestationFailed" }, now)).toEqual({ state: "attestationFailed" });
    expect([answerStatus({ failure: "aborted" }, now), answerStatus({ failure: "unauthenticated" }, now), answerStatus({ failure: "tooLarge" }, now)]).toEqual([undefined, undefined, undefined]);
  });

  it("keeps the newest observation and its snapshot identity, never lets an older one overwrite it, and never leaves a failed verification", () => {
    const feed = createStatusFeed();
    const listener = vi.fn();
    const unsubscribe = feed.subscribe(listener);
    const older = feed.begin();
    const newer = feed.begin();
    feed.observe(newer, { state: "unavailable" });
    const snapshot = feed.get();
    feed.observe(older, { state: "ok" });
    feed.observe(feed.begin(), { state: "unavailable" });
    expect([feed.get(), feed.get() === snapshot, listener.mock.calls.length]).toEqual([{ state: "unavailable" }, true, 1]);
    feed.observe(older, { state: "attestationFailed" });
    feed.observe(feed.begin(), { state: "ok" });
    unsubscribe();
    feed.observe(feed.begin(), undefined);
    expect([feed.get(), listener.mock.calls.length]).toEqual([{ state: "attestationFailed" }, 2]);
  });

  it("follows a client's Turns: a limit with its retry time, kept by a successful read, cleared by the next Turn the service runs", async () => {
    const { client, conversation } = scripted([
      () => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]),
      () => json(record([])),
      () => sse([started("t1"), { kind: "text.delta", text: "Hi" }, { kind: "turn.completed" }]),
    ]);
    const seen: unknown[] = [];
    client.subscribeStatus(() => seen.push(client.getStatus()));
    expect(await conversation.sendMessage("One")).toMatchObject({ status: "limit" });
    expect(client.getStatus()).toEqual({ state: "limit", retryAt: "2026-11-24T00:00:00.000Z", limitScope: "endUserDay" });
    await conversation.readHistory();
    expect(client.getStatus()).toMatchObject({ state: "limit" });
    expect(await conversation.sendMessage("Two")).toMatchObject({ status: "completed" });
    expect(seen).toEqual([{ state: "limit", retryAt: "2026-11-24T00:00:00.000Z", limitScope: "endUserDay" }, { state: "ok" }]);
  });

  it("publishes a limit of another scope with the same retry time as a change", async () => {
    const { client, conversation } = scripted([
      () => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]),
      () => sse([{ kind: "turn.limit", scope: "assistantDay", retryAt: "2026-11-24T00:00:00.000Z" }]),
    ]);
    const seen: unknown[] = [];
    client.subscribeStatus(() => seen.push(client.getStatus()));
    await conversation.sendMessage("One");
    await conversation.sendMessage("Two");
    expect(seen.map((status) => (status as { limitScope?: string }).limitScope)).toEqual(["endUserDay", "assistantDay"]);
  });

  it("takes a Turn's status from how it ended, not from the read that recovered it", async () => {
    const { client } = scripted([cutBeforeFin, () => json(record([]))]);
    expect(await client.openConversation("c").sendMessage("Hi")).toMatchObject({ status: "failed", reason: "streamBroken", endedBy: "transport" });
    expect(client.getStatus()).toEqual({ state: "unavailable" });
  });

  it("lets a request held back by a limit still move the watermark, so an older Turn ending later keeps the limit", () => {
    const feed = createStatusFeed();
    const limited = feed.begin();
    const older = feed.begin();
    const request = feed.begin();
    feed.observe(limited, { state: "limit", retryAt: "2026-11-24T00:00:00.000Z" }, "turn");
    feed.observe(request, { state: "unavailable" });
    feed.observe(older, { state: "ok" }, "turn");
    expect(feed.get()).toMatchObject({ state: "limit" });
  });

  it("reports a listener that throws and still tells the others", () => {
    const reportError = vi.fn();
    vi.stubGlobal("reportError", reportError);
    const feed = createStatusFeed();
    const second = vi.fn();
    feed.subscribe(() => {
      throw new Error("listener failed");
    });
    feed.subscribe(second);
    feed.observe(feed.begin(), { state: "unavailable" });
    vi.unstubAllGlobals();
    expect([reportError.mock.calls.length, second.mock.calls.length]).toEqual([1, 1]);
  });

  it("shows a Turn the service answered with a server error as unavailable until its Retry-After", async () => {
    const { client } = scripted([() => Response.json({ error: "internalError" }, { status: 503, headers: { "retry-after": "9" } })]);
    const outcome = await client.openConversation("c").sendMessage("Hi");
    expect(outcome).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 503, retryAt: expect.any(String) });
    expect(client.getStatus()).toEqual({ state: "unavailable", retryAt: outcome.status === "failed" && outcome.retryAt });
  });

  it("orders Turns and requests on one watermark: an older Turn's success never undoes a newer request's unavailable", () => {
    const feed = createStatusFeed();
    const turn = feed.begin();
    feed.observe(feed.begin(), { state: "unavailable" });
    feed.observe(turn, { state: "ok" }, "turn");
    expect(feed.get()).toEqual({ state: "unavailable" });
  });

  it("keeps a limit against every request, an unavailable one included, until a later Turn or a failed verification", () => {
    const feed = createStatusFeed();
    feed.observe(feed.begin(), { state: "limit", retryAt: "2026-11-24T00:00:00.000Z" }, "turn");
    feed.observe(feed.begin(), { state: "unavailable", retryAt: "2026-11-23T12:00:00.000Z" });
    expect(feed.get()).toMatchObject({ state: "limit" });
    feed.observe(feed.begin(), { state: "unavailable" }, "turn");
    expect(feed.get()).toEqual({ state: "unavailable" });
    feed.observe(0, { state: "attestationFailed" });
    expect(feed.get()).toEqual({ state: "attestationFailed" });
  });

  it("lets only a Turn started after a limit clear it, never an older Turn or another request", () => {
    const feed = createStatusFeed();
    const older = feed.begin();
    const newer = feed.begin();
    feed.observe(newer, { state: "limit", retryAt: "2026-11-24T00:00:00.000Z" }, "turn");
    feed.observe(older, { state: "ok" }, "turn");
    feed.observe(feed.begin(), { state: "ok" });
    expect(feed.get()).toMatchObject({ state: "limit" });
    feed.observe(feed.begin(), { state: "ok" }, "turn");
    expect(feed.get()).toEqual({ state: "ok" });
  });

  it("leaves the status alone for a history read asked not to observe it", async () => {
    const { client, conversation } = scripted([() => Response.json({ error: "internalError" }, { status: 503 }), () => json(record([]))]);
    await conversation.sendMessage("Hi");
    await conversation.readHistory(undefined, { observeStatus: false });
    expect(client.getStatus()).toEqual({ state: "unavailable" });
  });

  it("fails a read whose stale round could not be closed, keeping the closure's failure in the status", async () => {
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const { client, conversation } = scripted([stale, stale, () => Response.json({ error: "internalError" }, { status: 503, headers: { "retry-after": "4" } })]);
    await expect(conversation.read()).rejects.toMatchObject({ reason: "refused", httpStatus: 503 });
    expect(client.getStatus()).toMatchObject({ state: "unavailable", retryAt: expect.any(String) });
  });

  it("counts a Turn the service ran and failed on its own as a success for the status, ending a limit", async () => {
    const { client, conversation } = scripted([() => sse([{ kind: "turn.limit", scope: "endUserDay", retryAt: "2026-11-24T00:00:00.000Z" }]), () => sse([started("t1"), { kind: "turn.failed", failure: { reason: "modelFailed" } }])]);
    await conversation.sendMessage("One");
    expect(client.getStatus()).toMatchObject({ state: "limit" });
    expect(await conversation.sendMessage("Two")).toMatchObject({ status: "failed", reason: "modelFailed", endedBy: "service" });
    expect(client.getStatus()).toEqual({ state: "ok" });
  });

  it("keeps a Turn's limit when a request that started after the Turn ended before it", () => {
    const feed = createStatusFeed();
    const turn = feed.begin();
    feed.observe(feed.begin(), { state: "ok" });
    feed.observe(turn, { state: "limit", retryAt: "2026-11-24T00:00:00.000Z" }, "turn");
    expect(feed.get()).toMatchObject({ state: "limit" });
    const older = feed.begin();
    feed.observe(feed.begin(), { state: "limit", retryAt: "2026-11-25T00:00:00.000Z" }, "turn");
    feed.observe(older, { state: "limit", retryAt: "2026-11-24T00:00:00.000Z" }, "turn");
    expect(feed.get()).toMatchObject({ retryAt: "2026-11-25T00:00:00.000Z" });
  });

  it("publishes a success only once its body was read, and unavailable when the body breaks off", async () => {
    const breaking = () => {
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls > 1) {
            controller.error(new Error("dropped"));
            return;
          }
          controller.enqueue(new TextEncoder().encode('{"conversations":'));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    const { client } = scripted([() => Response.json({ error: "internalError" }, { status: 503 }), breaking]);
    await client.listConversations().catch(() => undefined);
    expect(client.getStatus()).toEqual({ state: "unavailable" });
    await expect(client.listConversations()).rejects.toBeDefined();
    expect(client.getStatus()).toEqual({ state: "unavailable" });
  });
});
