import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { entry, json, record, scripted, sentMessageID, sse, started, storedCall, toolCall } from "./helpers/scripted.js";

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
  it("answers idle when nothing runs, here or on the service, and when the service cannot cancel", async () => {
    const { conversation, urls } = scripted([() => json(record([]))]);
    expect(await conversation.stop()).toBe("idle");
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["GET"]);
    const notFound = () => new Response(JSON.stringify({ error: "notFound" }), { status: 404, headers: { "content-type": "application/json" } });
    const older = scripted([() => json(record([], "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f")), notFound]);
    expect(await older.conversation.stop()).toBe("idle");
    expect(older.urls).toHaveLength(2);
  });

  it("cancels the Turn the Conversation names running when nothing runs here, such as one another page sent", async () => {
    const running = "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f";
    const { conversation, urls } = scripted([() => json(record([], running)), () => json({ state: "cancelled" })]);
    expect(await conversation.stop()).toBe("cancelled");
    expect(urls.at(-1)).toMatch(/POST .*\/turns\/cancel$/);
    expect(sentMessageID()).toBe(running);
  });

  it("only stops waiting when the cancel fails", async () => {
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)),
      () => new Response(JSON.stringify({ error: "settlementFailed" }), { status: 500, headers: { "content-type": "application/json" } }),
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
  });

  it("leaves the end to the client when the client closes while its Stop waits for the cancel", async () => {
    const answered = gate();
    const { client, conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)),
      async () => {
        await answered.opened;
        return json({ state: "cancelled" });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    void conversation.stop();
    client.close();
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    answered.open();
  });

  it("gives the End User a Turn refused turnCancelled after this page's Stop reached the service first", async () => {
    const cancelled = gate();
    const answer = async (body: string) => {
      if (!body.includes("\"message\"")) {
        cancelled.open();
        return json({ state: "notRunning" });
      }
      await cancelled.opened;
      return new Response(JSON.stringify({ error: "turnCancelled" }), { status: 409, headers: { "content-type": "application/json" } });
    };
    const { conversation } = scripted([answer, answer]);
    const sending = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "turn.sending" && void sending.open() });
    await sending.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
  });

  it("gives the End User a cancel that ends a Turn this page stopped, even when the answer to its cancel failed", async () => {
    const released = gate();
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], released.opened, [cancelledFailure]),
      async () => {
        released.open();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return new Response(JSON.stringify({ error: "settlementFailed" }), { status: 500, headers: { "content-type": "application/json" } });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    await conversation.stop();
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
  });

  it("keeps the service's refusal of a Turn this page stopped while the service had not taken it", async () => {
    const refusedTurn = gate();
    const answer = async (body: string) => {
      if (!body.includes("\"message\"")) {
        refusedTurn.open();
        return json({ state: "notRunning" });
      }
      await refusedTurn.opened;
      return new Response(JSON.stringify({ error: "turnExceedsAssistantBudget" }), { status: 409, headers: { "content-type": "application/json" } });
    };
    const { conversation } = scripted([answer, answer]);
    const sending = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "turn.sending" && void sending.open() });
    await sending.opened;
    await conversation.stop();
    expect(await sent).toMatchObject({ status: "failed", reason: "refused", endedBy: "service", code: "turnExceedsAssistantBudget" });
  });

  it("gives the End User a failure that ends a Turn whose cancel the service confirmed", async () => {
    const released = gate();
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], released.opened, [cancelledFailure]),
      () => {
        released.open();
        return json({ state: "finished" });
      },
    ]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
  });

  it("does not close a stale round nor send the message again once stopped", async () => {
    const refused = gate();
    const { conversation, urls } = scripted([
      async () => {
        await refused.opened;
        return new Response(JSON.stringify({ error: "toolResultsRequired" }), { status: 409, headers: { "content-type": "application/json" } });
      },
      () => {
        refused.open();
        return json({ state: "notRunning" });
      },
    ]);
    const sent = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(urls).toHaveLength(2);
  });

  it("aborts the upload of a message's documents on a Stop and never sends the message", async () => {
    const uploading = gate();
    const documentID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const { conversation, urls } = scripted([
      () => new Response(JSON.stringify({ error: "documentNotFound" }), { status: 404, headers: { "content-type": "application/json" } }),
      async () => {
        uploading.open();
        await new Promise(() => undefined);
        return new Response(JSON.stringify({ documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }), { status: 201, headers: { "content-type": "application/json" } });
      },
    ]);
    const document = { conversationID: "c", file: new Blob(["notes"]), documentID, description: { documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }, sent: false };
    const sent = conversation.sendMessage("Read this", { documents: [document] });
    await uploading.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(urls.filter((url) => url.endsWith("/turns"))).toHaveLength(1);
  });

  it("only stops waiting when the cancel route answers 404, as on a service without cancellation", async () => {
    const notFound = () => new Response(JSON.stringify({ error: "notFound" }), { status: 404, headers: { "content-type": "application/json" } });
    const { conversation, urls } = scripted([() => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)), notFound]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    expect(urls.filter((url) => url.endsWith("/turns/cancel"))).toHaveLength(1);
  });

  it("cancels the running Turn by its messageID, shares one stop, and skips a send queued behind it", async () => {
    const released = gate();
    const { conversation, urls, bodies } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], released.opened, [cancelledFailure]),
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
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser", partialText: "Half" });
    expect(await queued).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(urls.filter((url) => url.endsWith("/turns"))).toHaveLength(1);
    const cancelAt = urls.findIndex((url) => /POST .*\/conversations\/c\/turns\/cancel$/.test(url));
    expect(JSON.parse(bodies[cancelAt] ?? "")).toEqual({});
    expect(sentMessageID()).toBe(sentMessageID(0));
  });

  it("answers finished when the Turn ended before the cancel reached it", async () => {
    const released = gate();
    const { conversation } = scripted([
      () => heldStream([started("t1"), { kind: "text.delta", text: "Done" }], released.opened, [{ kind: "turn.completed" }]),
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

  it("answers cancelled when the page stopped waiting and the service will not run the Turn", async () => {
    const page = new AbortController();
    const { conversation } = scripted([() => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined)), () => json({ state: "notRunning" })]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { signal: page.signal, onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    const stopping = conversation.stop();
    page.abort();
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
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
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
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
    const { client, conversation, bodies } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), answer, answer]);
    const running = gate();
    client.registerTool("getBalance", (_args, { signal }) => {
      signals.push(signal);
      running.open();
      return new Promise(() => undefined);
    });
    const sent = conversation.sendMessage("Balance?");
    await running.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(signals[0]?.aborted).toBe(true);
    const results = bodies.map((body) => JSON.parse(body || "{}")).find((body) => "toolResults" in body);
    expect(results).toEqual({
      toolResults: { turnID: "t1", cancelled: true, results: [{ callID: "c1", outcome: { status: "cancelled", message: "The End User stopped the reply, so the handler was stopped. Whether the action happened is unknown." } }] },
    });
  }, 10_000);
  it("answers a round that arrives after a Stop as cancelled, keeping the error of a call the service marked with a problem", async () => {
    const released = gate();
    const problemCall = { kind: "tool.call", callID: "c2", name: "missing", arguments: {}, problem: "unknownTool" };
    const { conversation, bodies } = scripted([
      () => heldStream([started("t1")], released.opened, [toolCall, problemCall, { kind: "turn.toolResultsRequired" }]),
      () => {
        released.open();
        return json({ state: "finished" });
      },
      () => sse([started("t2"), cancelledFailure]),
    ]);
    const sent = conversation.sendMessage("Balance?");
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(JSON.parse(bodies[2] ?? "")).toEqual({
      toolResults: {
        turnID: "t1",
        cancelled: true,
        results: [
          { callID: "c1", outcome: { status: "error", message: "The tool was not run: the End User stopped the reply before it started." } },
          { callID: "c2", outcome: { status: "error", message: "The tool was not run: no tool of this name is defined." } },
        ],
      },
    });
  });
  it("sends the results of handlers that ran as an ordinary round when the cancel fails, and only stops waiting", async () => {
    const answer = async (body: string) => {
      if (body.includes("toolResults")) {
        return heldStream([started("t2")], new Promise(() => undefined));
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      return new Response(JSON.stringify({ error: "notFound" }), { status: 404, headers: { "content-type": "application/json" } });
    };
    const { client, conversation, bodies } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), answer, answer]);
    const running = gate();
    client.registerTool("getBalance", (_args, { signal }) => {
      running.open();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("stopped"))));
    });
    const sent = conversation.sendMessage("Balance?");
    await running.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    const results = bodies.map((body) => JSON.parse(body || "{}")).find((body) => "toolResults" in body);
    expect(results).toEqual({
      toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: { status: "cancelled", message: "The End User stopped the reply, so the handler was stopped. Whether the action happened is unknown." } }] },
    });
  }, 10_000);

  it("aborts the document upload of another send while a reply runs", async () => {
    const uploading = gate();
    const reached = gate();
    const documentID = "0f8fad5b-d9cb-469f-a165-70867728950e";
    const { conversation } = scripted([
      () => new Response(JSON.stringify({ error: "documentNotFound" }), { status: 404, headers: { "content-type": "application/json" } }),
      async () => {
        uploading.open();
        await new Promise(() => undefined);
        return json({});
      },
      () => heldStream([started("t1"), { kind: "text.delta", text: "Half" }], reached.opened, [cancelledFailure]),
      () => json({ state: "cancelled" }),
    ]);
    const document = { conversationID: "c", file: new Blob(["notes"]), documentID, description: { documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }, sent: false };
    const withDocument = conversation.sendMessage("Read this", { documents: [document] });
    await uploading.opened;
    const typing = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void typing.open() });
    await typing.opened;
    const stopping = conversation.stop();
    expect(await withDocument).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    reached.open();
    expect(await stopping).toBe("cancelled");
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
  });
  it("cancels the Turn when a Stop comes from the handler of its turn.sending event", async () => {
    const released = gate();
    const answer = (body: string) => {
      if (body.includes('"message"')) {
        return heldStream([started("t1")], released.opened, [cancelledFailure]);
      }
      released.open();
      return json({ state: "cancelled" });
    };
    const { conversation, urls } = scripted([answer, answer]);
    let stopping: Promise<string> = Promise.resolve("");
    const sent = conversation.sendMessage("Hi", {
      onEvent: (event) => {
        if (event.kind === "turn.sending") {
          stopping = conversation.stop();
        }
      },
    });
    expect(await sent).toMatchObject({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(await stopping).toBe("cancelled");
    expect(urls.filter((url) => url.endsWith("/turns/cancel"))).toHaveLength(1);
  });

  it("stops locally when the cancel of a Turn sent again after a Stop fails", async () => {
    let tokens = 0;
    const renewing = gate();
    const renewed = gate();
    const cancels: string[] = [];
    let turns = 0;
    const answer = async (body: string) => {
      if (!body.includes('"message"')) {
        cancels.push(body);
        if (cancels.length === 1) {
          return json({ state: "notRunning" });
        }
        return new Response(JSON.stringify({ error: "settlementFailed" }), { status: 500, headers: { "content-type": "application/json" } });
      }
      turns += 1;
      if (turns === 1) {
        return new Response(JSON.stringify({ error: "tokenExpired" }), { status: 401, headers: { "content-type": "application/json" } });
      }
      return heldStream([started("t2"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined));
    };
    const { conversation } = scripted(Array(4).fill(answer), async () => {
      tokens += 1;
      if (tokens > 1) {
        renewing.open();
        await renewed.opened;
      }
      return { token: `wst_${tokens}`, expiresIn: 900 };
    });
    const sent = conversation.sendMessage("Hi");
    await renewing.opened;
    const stopping = conversation.stop();
    renewed.open();
    expect(await stopping).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    expect(cancels).toHaveLength(2);
  }, 10_000);
  it("answers cancelled when the service confirms the cancel, even if the stream broke", async () => {
    const broken = gate();
    const answer = (body: string) => {
      if (body.includes('"message"')) {
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(new TextEncoder().encode(frame(started("t1"), 1)));
              await broken.opened;
              controller.error(new Error("network"));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (body.includes("messageID")) {
        broken.open();
        return json({ state: "cancelled" });
      }
      return new Response(JSON.stringify({ error: "internalError" }), { status: 500, headers: { "content-type": "application/json" } });
    };
    const { conversation } = scripted(Array(6).fill(answer));
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "turn.started" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect(await sent).toMatchObject({ status: "failed", endedBy: "endUser" });
  });
  it("stops waiting for a stream that does not end 5 s after the service confirmed the cancel", async () => {
    const answer = (body: string) => {
      if (body.includes('"message"')) {
        return heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined));
      }
      return json({ state: "cancelled" });
    };
    const { conversation } = scripted([answer, answer]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    const startedAt = Date.now();
    expect(await conversation.stop()).toBe("cancelled");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(4_900);
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
  }, 15_000);

  it("does not close a stale round when the Stop lands during its read", async () => {
    const reading = gate();
    const read = gate();
    const staleRecord = record([entry(1, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]);
    const { conversation, urls } = scripted([
      () => new Response(JSON.stringify({ error: "toolResultsRequired" }), { status: 409, headers: { "content-type": "application/json" } }),
      async () => {
        reading.open();
        await read.opened;
        return json(staleRecord);
      },
      () => json({ state: "notRunning" }),
    ]);
    const sent = conversation.sendMessage("Hi");
    await reading.opened;
    const stopping = conversation.stop();
    read.open();
    expect(await sent).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(await stopping).toBe("cancelled");
    expect(urls.filter((url) => url.startsWith("POST") && url.endsWith("/turns"))).toHaveLength(1);
  });
  it("answers cancelled when the service will not run the Turn and its delivery then fails for another reason", async () => {
    const cancelled = gate();
    const answer = async (body: string) => {
      if (body.includes('"message"')) {
        await cancelled.opened;
        return new Response(JSON.stringify({ error: "internalError" }), { status: 500, headers: { "content-type": "application/json" } });
      }
      if (body.includes("messageID")) {
        setTimeout(cancelled.open, 10);
        return json({ state: "notRunning" });
      }
      return json(record([]));
    };
    const { conversation } = scripted(Array(6).fill(answer));
    const sending = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "turn.sending" && void sending.open() });
    await sending.opened;
    expect(await conversation.stop()).toBe("cancelled");
    expect((await sent).status).toBe("failed");
  });

  it("sends the value of a handler that finished and the outcome of the one it stopped when the cancel fails at once", async () => {
    const rateCall = { kind: "tool.call", callID: "c2", name: "getRate", arguments: {} };
    const answer = (body: string) => {
      if (body.includes("toolResults")) {
        return heldStream([started("t2")], new Promise(() => undefined));
      }
      return new Response(JSON.stringify({ error: "notFound" }), { status: 404, headers: { "content-type": "application/json" } });
    };
    const { client, conversation, bodies } = scripted([() => sse([started("t1"), toolCall, rateCall, { kind: "turn.toolResultsRequired" }]), answer, answer]);
    const running = gate();
    client.registerTool("getBalance", () => ({ balance: 5 }));
    client.registerTool("getRate", () => {
      running.open();
      return new Promise(() => undefined);
    });
    const sent = conversation.sendMessage("Balance?");
    await running.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    const results = bodies.map((body) => JSON.parse(body || "{}")).filter((body) => "toolResults" in body);
    expect(results).toEqual([
      {
        toolResults: {
          turnID: "t1",
          results: [
            { callID: "c1", outcome: { status: "ok", result: { balance: 5 } } },
            { callID: "c2", outcome: { status: "cancelled", message: "The End User stopped the reply, so the handler was stopped. Whether the action happened is unknown." } },
          ],
        },
      },
    ]);
  }, 10_000);

  it("stops waiting for the results of a failed cancel once a read after a lost response shows them stored", async () => {
    let lost = false;
    const answer = (body: string) => {
      if (body.includes("toolResults")) {
        lost = true;
        throw new TypeError("network");
      }
      if (lost) {
        const resultsID = sentMessageID();
        return json(record([entry(1, "t2", { kind: "toolResults", messageID: resultsID, results: [{ callID: "c1", outcome: { status: "ok", result: 5 } }] })], resultsID));
      }
      return new Response(JSON.stringify({ error: "notFound" }), { status: 404, headers: { "content-type": "application/json" } });
    };
    const { client, conversation, urls } = scripted([() => sse([started("t1"), toolCall, { kind: "turn.toolResultsRequired" }]), answer, answer, answer, answer]);
    const running = gate();
    let finish: (value: number) => void = () => undefined;
    client.registerTool("getBalance", () => {
      running.open();
      return new Promise<number>((resolve) => {
        finish = resolve;
      });
    });
    const sent = conversation.sendMessage("Balance?");
    await running.opened;
    const stopping = conversation.stop();
    finish(5);
    expect(await stopping).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
    expect(urls.filter((url) => url.startsWith("GET"))).toHaveLength(1);
  }, 10_000);

  it("cancels the Turn it is given without reading the Conversation, so a newer Turn keeps running", async () => {
    const followed = "6f1c2f9e-2a4b-4c1d-9e8f-0a1b2c3d4e5f";
    const { conversation, urls } = scripted([() => json({ state: "finished" })]);
    expect(await conversation.stop(followed)).toBe("finished");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/POST .*\/turns\/cancel$/);
    expect(sentMessageID()).toBe(followed);
  });

  it.each([false, true])("cancels the results Turn of a stale round read() closes, before it starts (message queued: %s)", async (queued) => {
    const admitted = gate();
    const staleRecord = record([entry(1, "t0", { kind: "toolCalls", text: "", calls: [storedCall], outstanding: true })]);
    let reads = 0;
    let resultsID = "";
    const cancels: string[] = [];
    const answer = async (body: string) => {
      if (body.includes("toolResults")) {
        resultsID = sentMessageID();
        await admitted.opened;
        return sse([started("t1"), cancelledFailure]);
      }
      if (body.includes('"message"')) {
        return sse([started("t2"), { kind: "turn.completed" }]);
      }
      if (body.includes("messageID")) {
        cancels.push(sentMessageID());
        admitted.open();
        return json({ state: "notRunning" });
      }
      reads += 1;
      if (reads <= 2) {
        return json(staleRecord);
      }
      return json(record([]));
    };
    const { conversation, urls } = scripted(Array(8).fill(answer));
    const reading = conversation.read().catch(() => undefined);
    await vi.waitFor(() => expect(resultsID).not.toBe(""));
    let next: Promise<unknown> = Promise.resolve(undefined);
    if (queued) {
      next = conversation.sendMessage("Next");
    }
    expect(await conversation.stop()).toBe("cancelled");
    expect(cancels).toEqual([resultsID]);
    if (queued) {
      expect(await next).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    }
    await reading;
    expect(urls.filter((url) => url.startsWith("POST") && url.endsWith("/turns"))).toHaveLength(1);
  });

  it("runs no other handler once the first one stops the reply synchronously", async () => {
    const rateCall = { kind: "tool.call", callID: "c2", name: "getRate", arguments: {} };
    const answer = (body: string) => {
      if (body.includes("toolResults")) {
        return sse([started("t2"), cancelledFailure]);
      }
      return json({ state: "cancelled" });
    };
    const { client, conversation } = scripted([() => sse([started("t1"), toolCall, rateCall, { kind: "turn.toolResultsRequired" }]), answer, answer]);
    let stopping: Promise<string> = Promise.resolve("");
    let rates = 0;
    client.registerTool("getBalance", () => {
      stopping = conversation.stop();
      return 5;
    });
    client.registerTool("getRate", () => {
      rates += 1;
      return 1;
    });
    expect(await conversation.sendMessage("Balance?")).toEqual({ status: "failed", reason: "cancelled", endedBy: "endUser" });
    expect(await stopping).toBe("cancelled");
    expect(rates).toBe(0);
  });

  it("answers local when the cancel never gets its answer, 5 s after the Stop", async () => {
    const answer = (body: string) => {
      if (body.includes('"message"')) {
        return heldStream([started("t1"), { kind: "text.delta", text: "Half" }], new Promise(() => undefined));
      }
      return new Promise<Response>(() => undefined);
    };
    const { conversation } = scripted([answer, answer]);
    const reached = gate();
    const sent = conversation.sendMessage("Hi", { onEvent: (event) => event.kind === "text.delta" && void reached.open() });
    await reached.opened;
    expect(await conversation.stop()).toBe("local");
    expect(await sent).toMatchObject({ status: "failed", reason: "aborted", endedBy: "endUser" });
  }, 15_000);

  it("answers idle when the read of the running Turn never gets its answer, 5 s after the Stop", async () => {
    const { conversation } = scripted([() => new Promise<Response>(() => undefined)]);
    expect(await conversation.stop()).toBe("idle");
  }, 15_000);
});
