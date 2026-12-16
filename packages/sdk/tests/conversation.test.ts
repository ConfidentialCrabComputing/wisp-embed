import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import { InvalidDocument } from "../src/messageDocuments.js";
import { RequestFailed } from "../src/transport.js";
import { sealedFetch } from "./helpers/sealedFetch.js";

const opened: AssistantClient[] = [];

afterEach(() => {
  for (const client of opened.splice(0)) {
    client.close();
  }
});

const getSessionToken = async () => ({ token: "wst_test", expiresIn: 900 });

type Frame = { eventID?: string; data: unknown };

function sse(frames: Frame[], status = 200): Response {
  const text = frames
    .map((frame) => {
      let lines = "";
      if (frame.eventID !== undefined) {
        lines += `id: ${frame.eventID}\n`;
      }
      let data = JSON.stringify(frame.data);
      if (typeof frame.data === "string") {
        data = frame.data;
      }
      return `${lines}data: ${data}\n\n`;
    })
    .join("");
  return new Response(text, { status, headers: { "content-type": "text/event-stream" } });
}

function event(seq: number, rest: Record<string, unknown>): Frame {
  return { eventID: String(seq), data: { seq, ...rest } };
}

const started = event(1, { kind: "turn.started", turnID: "t" });

function conversationAnswering(response: () => Response | Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async () => response());
  const client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a b", getSessionToken, fetch: sealedFetch(fetcher), verification: "off" });
  opened.push(client);
  return { fetcher, client, conversation: client.openConversation("c") };
}

const oneDocumentPerMessage: typeof fetch = async (url, init) => {
  if (String(url).endsWith("/capabilities")) {
    return Response.json({
      maxMessageBytes: 16_384,
      images: { readable: true, mediaTypes: ["image/png"], maxImageBytes: 1024, maxImagesPerMessage: 1 },
      documents: { mediaTypes: ["text/plain"], maxDocumentBytes: 1024, maxDocumentsPerMessage: 1 },
      dictation: false,
    });
  }
  if (init?.method === "DELETE") {
    return new Response(null, { status: 204 });
  }
  const documentID = String(url).split("/").at(-1) ?? "";
  return Response.json({ documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true }, { status: 201 });
};

describe("a Conversation", () => {
  it("posts the message to the Assistant's Turn route and reports events until completed", async () => {
    const { fetcher, conversation } = conversationAnswering(() => sse([started, event(2, { kind: "text.delta", text: "Hi" }), event(3, { kind: "turn.completed" })]));
    const onEvent = vi.fn();
    expect(await conversation.sendMessage("Hello", { onEvent })).toEqual({ status: "completed", text: "Hi" });
    expect(onEvent.mock.calls.map(([received]) => received)).toEqual([
      { kind: "turn.sending", messageID: JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).messageID },
      { seq: 1, kind: "turn.started", turnID: "t" },
      { seq: 2, kind: "text.delta", text: "Hi" },
      { seq: 3, kind: "turn.completed" },
    ]);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://embed.example/v1/assistants/a%20b/conversations/c/turns");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ messageID: expect.stringMatching(/^[0-9a-f-]{36}$/), message: { text: "Hello" } });
    expect(init?.headers).toEqual({ authorization: "Bearer wst_test", "content-type": "application/json", accept: "text/event-stream" });
  });

  it("removes a prepared document from the Conversation it was uploaded to, even through another Conversation's handle", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const documentID = "00000000-0000-4000-8000-000000000002";
    const description = { documentID, name: "notes.txt", mediaType: "text/plain", byteLength: 5, characters: 5, readable: true };
    await conversation.removeDocument({ conversationID: "d", file: new Blob(["notes"]), documentID, description, sent: false });
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe(`https://embed.example/v1/assistants/a%20b/conversations/d/documents/${documentID}`);
    expect(init?.method).toBe("DELETE");
  });

  it("frees a document's place in the message once it is removed", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    fetcher.mockImplementation(oneDocumentPerMessage);
    const notes = await conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).rejects.toEqual(new InvalidDocument("tooManyDocuments"));
    await conversation.removeDocument(notes);
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).resolves.toMatchObject({ sent: false });
  });

  it("drops the prepared documents of a deleted Conversation and still refuses its id for a new Conversation", async () => {
    const { fetcher, client, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    fetcher.mockImplementation(oneDocumentPerMessage);
    await conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await client.deleteConversation("C");
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).resolves.toMatchObject({ sent: false });
    const chosen = "0f8fad5b-d9cb-469f-a165-70867728950e";
    client.startConversation({ conversationID: chosen });
    await client.deleteConversation(chosen);
    expect(() => client.startConversation({ conversationID: chosen })).toThrow(RangeError);
  });

  it("waits for a document preparation that runs before it deletes, then drops the prepared documents", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading: () => void = () => undefined;
    const readingCapabilities = new Promise<void>((resolve) => {
      reading = resolve;
    });
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/capabilities")) {
        reading();
        await held;
      }
      return oneDocumentPerMessage(url, init);
    });
    const preparing = conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await readingCapabilities;
    const deleting = conversation.delete();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const methods = () => fetcher.mock.calls.map(([, init]) => init?.method ?? "GET");
    expect(methods()).toEqual(["GET"]);
    release();
    await preparing;
    await deleting;
    expect(methods()).toEqual(["GET", "PUT", "DELETE"]);
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).resolves.toMatchObject({ sent: false });
  });

  it("stops waiting with aborted when the signal of delete aborts, and sends no DELETE", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    let reading: () => void = () => undefined;
    const readingCapabilities = new Promise<void>((resolve) => {
      reading = resolve;
    });
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/capabilities")) {
        reading();
        await new Promise(() => undefined);
      }
      return oneDocumentPerMessage(url, init);
    });
    void conversation.prepareDocument(new Blob(["notes"]), "notes.txt").catch(() => undefined);
    await readingCapabilities;
    const controller = new AbortController();
    const deleting = conversation.delete(controller.signal);
    controller.abort();
    await expect(deleting).rejects.toEqual(new RequestFailed("aborted"));
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("reports a failed Turn with its reason and skips unknown kinds", async () => {
    const { conversation } = conversationAnswering(() =>
      sse([started, event(2, { kind: "tool.progress", name: "x" }), event(3, { kind: "turn.failed", failure: { reason: "modelFailed" } })]),
    );
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "modelFailed" });
  });

  it("reports a failed Turn whose reason a newer service added as a model failure", async () => {
    const { conversation } = conversationAnswering(() => sse([started, event(2, { kind: "turn.failed", failure: { reason: "brandNew" } })]));
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "modelFailed" });
  });

  it("treats broken numbering, a mismatched id, bad JSON or a malformed known event as a protocol error", async () => {
    const streams: Frame[][] = [
      [started, event(3, { kind: "text.delta", text: "a" }), event(3, { kind: "turn.completed" })],
      [started, { eventID: "9", data: { seq: 2, kind: "turn.completed" } }],
      [event(1, { kind: "text.delta", text: "before the start" })],
      [started, event(2, { kind: "turn.started", turnID: "u" })],
      [{ data: { seq: 1, kind: "turn.completed" } }],
      [{ eventID: "1", data: "not json" }],
      [event(1, { kind: "text.delta" })],
    ];
    for (const frames of streams) {
      const { conversation } = conversationAnswering(() => sse(frames));
      expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "protocolError" });
    }
  });

  it("reports a broken stream when it ends early or breaks, and a lost response when it never starts", async () => {
    const ended = conversationAnswering(() => sse([]));
    expect(await ended.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken" });
    const broken = conversationAnswering(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("reset"));
            },
          }),
        ),
    );
    expect(await broken.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken" });
    const offline = conversationAnswering(() => Promise.reject(new TypeError("offline")));
    expect(await offline.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "responseLost" });
    const refusedThenBroken = conversationAnswering(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"error":'));
            },
            pull(controller) {
              controller.error(new Error("reset"));
            },
          }),
          { status: 500, headers: { "content-type": "text/event-stream" } },
        ),
    );
    expect(await refusedThenBroken.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken" });
  });

  it("reports a refused request with its status and code", async () => {
    const { conversation } = conversationAnswering(() => new Response(JSON.stringify({ error: "assistantNotFound" }), { status: 404 }));
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "refused", httpStatus: 404, code: "assistantNotFound" });
  });

  it("lets an error thrown by onEvent reach the caller", async () => {
    const { conversation } = conversationAnswering(() => sse([started, event(2, { kind: "turn.completed" })]));
    await expect(
      conversation.sendMessage("Hello", {
        onEvent: () => {
          throw new Error("handler bug");
        },
      }),
    ).rejects.toThrow("handler bug");
  });

  it("uses the global fetch by default", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(sealedFetch(async () => sse([started, event(2, { kind: "turn.completed" })])));
    const client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken, verification: "off" });
    opened.push(client);
    expect(await client.openConversation("c").sendMessage("Hello")).toEqual({ status: "completed", text: "" });
    expect(spy.mock.calls.map(([input]) => new URL(String(input)).pathname.slice(0, 6))).toEqual(["/v1/ha", "/v1/c/"]);
    spy.mockRestore();
  });
});
