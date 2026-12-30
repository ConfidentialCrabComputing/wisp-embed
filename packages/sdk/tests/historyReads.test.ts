import { describe, expect, it } from "vitest";
import { entry, json, record, scripted, sse, started, storedCall } from "./helpers/scripted.js";

describe("history reads and aborted requests", () => {
  it("reads history passively, leaving an outstanding round alone where read() closes it", async () => {
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const { conversation, urls } = scripted([stale]);
    expect((await conversation.readHistory()).entries.map((stored) => stored.kind)).toEqual(["endUserMessage", "toolCalls"]);
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["GET"]);
  });

  it("gives the history with its outstanding round when a suspension refuses to close it", async () => {
    const stale = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const newer = () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi, read again" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    const { conversation, urls } = scripted([stale, newer, () => Response.json({ error: "publicAccessOff" }, { status: 403 })]);
    const read = await conversation.read();
    expect([read.entries.map((stored) => stored.kind), read.entries[0]]).toEqual([["endUserMessage", "toolCalls"], expect.objectContaining({ text: "Hi, read again" })]);
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["GET", "GET", "POST"]);
  });

  it("stops a read that would close a stale round once its caller aborts, sending nothing", async () => {
    const controller = new AbortController();
    const stale = () => {
      controller.abort();
      return json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" }), entry(2, "t1", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]));
    };
    const { conversation, urls } = scripted([stale]);
    await expect(conversation.read(controller.signal)).rejects.toMatchObject({ reason: "aborted" });
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["GET"]);
  });

  it("keeps the text streamed before a broken stream as partial text when recovery does not find the Turn", async () => {
    const broken = () => {
      let pulls = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls > 1) {
            controller.error(new Error("dropped"));
            return;
          }
          controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1"}\n\nid: 2\ndata: {"seq":2,"kind":"text.delta","text":"Half"}\n\n'));
        },
      });
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    const { client } = scripted([broken, () => json(record([]))]);
    expect(await client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport", partialText: "Half" });
    const ended = () => sse([started("t2"), { kind: "text.delta", text: "Cut" }]);
    const again = scripted([ended, () => json(record([]))]);
    expect(await again.client.openConversation("c").sendMessage("Hi")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport", partialText: "Cut" });
  });

  it("ends a Contextual Update and an image read whose caller aborts, sending nothing", async () => {
    const { conversation, urls } = scripted([]);
    const controller = new AbortController();
    controller.abort();
    await expect(conversation.addContextualUpdate("Selected", controller.signal)).rejects.toMatchObject({ reason: "aborted" });
    await expect(conversation.readImage(1, 0, controller.signal)).rejects.toMatchObject({ reason: "aborted" });
    expect(urls).toEqual([]);
  });
});
