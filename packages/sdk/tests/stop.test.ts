import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { json, record, scripted, sentMessageID, sse, started, toolCall } from "./helpers/scripted.js";

const capabilities = (cancellation: boolean) => () =>
  json({ maxMessageBytes: 16_384, images: { readable: true, mediaTypes: ["image/png"], maxImageBytes: 2_097_152, maxImagesPerMessage: 5 }, dictation: false, cancellation });

function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

function frame(event: Record<string, unknown>, seq: number): string {
  return `id: ${seq}\ndata: ${JSON.stringify({ seq, ...event })}\n\n`;
}

function heldStream(before: Record<string, unknown>[], held: Promise<void>, after: Record<string, unknown>[] = []): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      before.forEach((event, index) => controller.enqueue(encoder.encode(frame(event, index + 1))));
      await held;
      after.forEach((event, index) => controller.enqueue(encoder.encode(frame(event, before.length + index + 1))));
      controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const cancelledFailure = { kind: "turn.failed", failure: { reason: "cancelled" } };

describe("stopping a reply", () => {
  it("answers idle when nothing runs, here or on the service", async () => {
    const { conversation, urls } = scripted([capabilities(true), () => json(record([]))]);
    expect(await conversation.stop()).toBe("idle");
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["GET", "GET"]);
    const older = scripted([capabilities(false)]);
    expect(await older.conversation.stop()).toBe("idle");
    expect(older.urls).toHaveLength(1);
  });

  it("cancels the Turn the Conversation names running when nothing runs here, such as one another page sent", async () => {
    const running = "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f";
    const { conversation, urls } = scripted([capabilities(true), () => json(record([], running)), () => json({ state: "cancelled" })]);
    expect(await conversation.stop()).toBe("cancelled");
    expect(urls.at(-1)).toMatch(/POST .*\/turns\/cancel$/);
    expect(sentMessageID()).toBe(running);
  });

  it("tries the cancel when the capabilities cannot be read", async () => {
    const released = gate();
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], released.opened, [cancelledFailure]),
      () => new Response(JSON.stringify({ error: "internalError" }), { status: 500, headers: { "content-type": "application/json" } }),
      () => {
        released.open();
        return json({ state: "cancelled" });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled" });
  });

  it("does not close a stale round nor send the message again once stopped", async () => {
    const refused = gate();
    const { conversation, urls } = scripted([
      async () => {
        await refused.opened;
        return new Response(JSON.stringify({ error: "toolResultsRequired" }), { status: 409, headers: { "content-type": "application/json" } });
      },
      capabilities(true),
      () => {
        refused.open();
        return json({ state: "notRunning" });
      },
    ]);
    const sent = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled" });
    expect(urls).toHaveLength(3);
  });

  it("never sends a message again after a Stop during the upload of its documents", async () => {
    const uploading = gate();
    const uploaded = gate();
    const documentID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const { conversation, urls } = scripted([
      () => new Response(JSON.stringify({ error: "documentNotFound" }), { status: 404, headers: { "content-type": "application/json" } }),
      async () => {
        uploading.open();
        await uploaded.opened;
        return new Response(JSON.stringify({ documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }), { status: 201, headers: { "content-type": "application/json" } });
      },
    ]);
    const document = { conversationID: "c", file: new Blob(["notes"]), documentID, description: { documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }, sent: false };
    const sent = conversation.sendMessage("Read this", { documents: [document] });
    await uploading.opened;
    const stopping = conversation.stop();
    uploaded.open();
    expect(await stopping).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled" });
    expect(urls.filter((url) => url.endsWith("/turns"))).toHaveLength(1);
  });

  it("only stops waiting when the service does not advertise cancellation", async () => {
    const { conversation, urls } = scripted([() => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)), capabilities(false)]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted" });
    expect(urls.some((url) => url.endsWith("/turns/cancel"))).toBe(false);
  });

  it("cancels the running Turn by its messageID, shares one stop, and skips a send queued behind it", async () => {
    const released = gate();
    const { conversation, urls, bodies } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], released.opened, [cancelledFailure]),
      capabilities(true),
      () => {
        released.open();
        return json({ state: "cancelled" });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    const queued = conversation.sendMessage("Next");
    const [first, second] = [conversation.stop(), conversation.stop()];
    expect(first).toBe(second);
    expect(await first).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", partialText: "Half" });
    expect(await queued).toEqual({ status: "failed", reason: "cancelled" });
    expect(urls.filter((url) => url.endsWith("/turns"))).toHaveLength(1);
    expect(urls.at(-1)).toMatch(/POST .*\/conversations\/c\/turns\/cancel$/);
    expect(sentMessageID()).toBe(sentMessageID(0));
    expect(JSON.parse(bodies.at(-1) ?? "")).toEqual({});
  });

  it("answers finished when the Turn ended before the cancel reached it", async () => {
    const released = gate();
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Done" }], released.opened, [{ kind: "turn.completed" }]),
      capabilities(true),
      () => {
        released.open();
        return json({ state: "finished" });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("finished");
    expect(await sent).toEqual({ status: "completed", text: "Done" });
  });

  it("answers cancelled when the page stopped waiting but the service confirms the cancel", async () => {
    const page = new AbortController();
    const { conversation } = scripted([() => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)), capabilities(true), () => json({ state: "cancelled" })]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { signal: page.signal, onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    const stopping = conversation.stop();
    page.abort();
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted" });
    expect(await stopping).toBe("cancelled");
  });

  it("cancels a send still waiting for its images to be checked, without sending it", async () => {
    const checked = gate();
    const { conversation, urls } = scripted([
      async () => {
        await checked.opened;
        return capabilities(true)();
      },
    ]);
    const image = new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" });
    const sent = conversation.sendMessage("Look", { images: [image] });
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    const stopping = conversation.stop();
    checked.open();
    expect(await stopping).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled" });
    expect(urls).toHaveLength(1);
  });

  it("stops a Client Tool round: the running handler is told why, and the round closes as cancelled", async () => {
    const signals: AbortSignal[] = [];
    const answer = (body: string) => {
      if (body.includes("toolResults")) {
        return sse([started("t2"), cancelledFailure]);
      }
      return json({ state: "finished" });
    };
    const { client, conversation, bodies } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), capabilities(true), answer, answer]);
    const running = gate();
    client.registerTool("getBalance", (_args, { signal }) => {
      signals.push(signal);
      running.open();
      return new Promise(() => undefined);
    });
    const sent = conversation.sendMessage("Balance?");
    await running.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled" });
    expect(signals[0]?.aborted).toBe(true);
    const results = bodies.map((body) => JSON.parse(body || "{}")).find((body) => "toolResults" in body);
    expect(results).toEqual({
      toolResults: { turnID: "t1", cancelled: true, results: [{ callID: "c1", outcome: { status: "cancelled", message: "The End User stopped the reply, so the handler was stopped. Whether the action happened is unknown." } }] },
    });
  }, 10_000);
});
