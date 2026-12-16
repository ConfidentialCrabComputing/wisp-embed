import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { json, scripted, sentMessageID, sse, started, toolCall } from "./helpers/scripted.js";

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
  it("answers idle with nothing running, and sends nothing", async () => {
    const { conversation, urls } = scripted([]);
    expect(await conversation.stop()).toBe("idle");
    expect(urls).toEqual([]);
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
