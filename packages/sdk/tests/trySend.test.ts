import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { gate } from "./helpers/channelHarness.js";
import { entry, json, record, scripted, sse, started, storedCall, toolCall } from "./helpers/scripted.js";

const turnPosts = (urls: string[]) => urls.filter((url) => url.startsWith("POST") && url.endsWith("/turns"));

describe("refusing a send while busy", () => {
  it("refuses the second of two sends made in the same tick, and sends it once the first settles", async () => {
    const { conversation, urls } = scripted([() => sse([started("t1"), { kind: "text.delta", text: "One" }, { kind: "turn.completed" }]), () => sse([started("t2"), { kind: "text.delta", text: "Two" }, { kind: "turn.completed" }])]);
    const first = conversation.trySendMessage("First");
    const second = conversation.trySendMessage("Second");
    expect(await second).toEqual({ status: "busy" });
    expect(await first).toEqual({ status: "completed", text: "One" });
    expect(turnPosts(urls)).toHaveLength(1);
    expect(await conversation.trySendMessage("Second")).toEqual({ status: "completed", text: "Two" });
    expect(turnPosts(urls)).toHaveLength(2);
  });

  it("refuses while a send runs its Client Tool round, and leaves that round alone", async () => {
    const released = gate();
    const answered = gate();
    const { client, conversation, urls } = scripted([
      () => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]),
      () => sse([started("t2"), { kind: "text.delta", text: "Done" }, { kind: "turn.completed" }]),
    ]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", async (_arguments, { signal }) => {
      signals.push(signal);
      answered.open();
      await released.opened;
      return 5;
    });
    const running = conversation.sendMessage("Balance?");
    await answered.opened;
    expect(await conversation.trySendMessage("Again")).toEqual({ status: "busy" });
    expect(signals[0]?.aborted).toBe(false);
    released.open();
    expect(await running).toEqual({ status: "completed", text: "Done" });
    expect(turnPosts(urls)).toHaveLength(2);
  });

  it("refuses while a send waits in the queue behind another, also through a second handle of the same Conversation, with a new object each time", async () => {
    const held = gate();
    const { client, conversation, urls } = scripted([
      async () => {
        await held.opened;
        return sse([started("t1"), { kind: "turn.completed" }]);
      },
      () => sse([started("t2"), { kind: "turn.completed" }]),
    ]);
    const other = client.openConversation("c");
    const running = conversation.sendMessage("First");
    const queued = conversation.sendMessage("Second");
    await vi.waitFor(() => expect(turnPosts(urls)).toHaveLength(1));
    const third = await conversation.trySendMessage("Third");
    const fourth = await other.trySendMessage("Fourth");
    expect([third, fourth]).toEqual([{ status: "busy" }, { status: "busy" }]);
    expect(third).not.toBe(fourth);
    held.open();
    await Promise.all([running, queued]);
    expect(turnPosts(urls)).toHaveLength(2);
  });

  it("refuses while a send with an image waits for the capabilities, before its chain starts", async () => {
    const held = gate();
    const { conversation, urls } = scripted([
      async () => {
        await held.opened;
        return json({ maxMessageBytes: 16_384, images: { readable: true, mediaTypes: ["image/png"], maxImageBytes: 2_097_152, maxImagesPerMessage: 5 }, dictation: false });
      },
      () => sse([started("t1"), { kind: "turn.completed" }]),
    ]);
    const image = new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" });
    const sending = conversation.sendMessage("Look", { images: [image] });
    expect(await conversation.trySendMessage("Now")).toEqual({ status: "busy" });
    held.open();
    await sending;
    expect(turnPosts(urls)).toHaveLength(1);
  });

  it("refuses while read() closes a stale round", async () => {
    const posted = gate();
    const released = gate();
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const { conversation, urls } = scripted([
      stale,
      stale,
      async () => {
        posted.open();
        await released.opened;
        return sse([started("t2"), { kind: "turn.completed" }]);
      },
      () => json(record([])),
    ]);
    const reading = conversation.read();
    await posted.opened;
    expect(await conversation.trySendMessage("Now")).toEqual({ status: "busy" });
    released.open();
    await reading;
    await vi.waitFor(() => expect(turnPosts(urls)).toHaveLength(1));
  });

  it("answers aborted, not busy, once the client closes or the caller's signal is aborted", async () => {
    const held = gate();
    const { client, conversation } = scripted([
      async () => {
        await held.opened;
        return sse([started("t1"), { kind: "turn.completed" }]);
      },
    ]);
    const running = conversation.sendMessage("First");
    const aborted = new AbortController();
    aborted.abort();
    expect(await conversation.trySendMessage("Second", { signal: aborted.signal })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    client.close();
    expect(await conversation.trySendMessage("Third")).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    held.open();
    await running;
  });

  it("answers aborted, not busy, once the Conversation is deleted", async () => {
    const { conversation } = scripted([() => new Response(null, { status: 204 })]);
    await conversation.delete();
    expect(await conversation.trySendMessage("Late")).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
  });
});
