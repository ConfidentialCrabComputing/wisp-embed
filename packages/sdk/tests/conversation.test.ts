import { afterEach, describe, expect, it, vi } from "vitest";
import { createAssistantClient } from "../src/client.js";
import type { AssistantClient } from "../src/client.js";
import { InvalidDocument } from "../src/messageDocuments.js";
import { RequestFailed } from "../src/transport.js";
import { gate } from "./helpers/channelHarness.js";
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
    expect(init?.headers).toEqual({ authorization: "Bearer wst_test", "content-type": "application/json", accept: "text/event-stream", "x-wisp-max-calls-per-round": "64" });
  });

  it("passes the timings of the Turn's end to onEvent", async () => {
    const timings = { providerID: "tinfoil", waitMs: 120, firstTokenMs: 640, outputTokensPerSecond: 85.5 };
    const { conversation } = conversationAnswering(() => sse([started, event(2, { kind: "text.delta", text: "Hi" }), event(3, { kind: "turn.completed", timings })]));
    const onEvent = vi.fn();
    await conversation.sendMessage("Hello", { onEvent });
    expect(onEvent.mock.calls.at(-1)?.[0]).toEqual({ seq: 3, kind: "turn.completed", timings });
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

  it("refuses document work once it is deleted, and its id stays refused for a new Conversation", async () => {
    const { fetcher, client, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    fetcher.mockImplementation(oneDocumentPerMessage);
    const notes = await conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await conversation.delete();
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).rejects.toEqual(new RequestFailed("aborted"));
    expect(await conversation.sendMessage("Read", { documents: [notes] })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    const chosen = "0f8fad5b-d9cb-469f-a165-70867728950e";
    client.startConversation({ conversationID: chosen });
    await client.deleteConversation(chosen);
    expect(() => client.startConversation({ conversationID: chosen })).toThrow(RangeError);
  });

  it("takes documents again through a handle opened later when its deletion failed", async () => {
    const { fetcher, client, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "DELETE") {
        return Response.json({ error: "unavailable" }, { status: 503 });
      }
      return oneDocumentPerMessage(url, init);
    });
    await expect(conversation.delete()).rejects.toMatchObject({ httpStatus: 503 });
    await expect(client.openConversation("c").prepareDocument(new Blob(["notes"]), "notes.txt")).resolves.toMatchObject({ sent: false });
  });

  it("resolves and refuses documents when the service did not hold the Conversation", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "DELETE") {
        return Response.json({ error: "conversationNotFound" }, { status: 404 });
      }
      return oneDocumentPerMessage(url, init);
    });
    await conversation.delete();
    await expect(conversation.prepareDocument(new Blob(["notes"]), "notes.txt")).rejects.toEqual(new RequestFailed("aborted"));
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("keeps counting an upload that runs when its deletion is aborted", async () => {
    const { fetcher, client, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const upload = gate();
    const uploadSeen = gate();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "PUT") {
        uploadSeen.open();
        await upload.opened;
      }
      return oneDocumentPerMessage(url, init);
    });
    const uploading = conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await uploadSeen.opened;
    const controller = new AbortController();
    const deleting = conversation.delete(controller.signal);
    controller.abort();
    await expect(deleting).rejects.toEqual(new RequestFailed("aborted"));
    upload.open();
    await uploading;
    await expect(conversation.prepareDocument(new Blob(["notes"]), "more.txt")).rejects.toEqual(new RequestFailed("aborted"));
    await expect(client.openConversation("c").prepareDocument(new Blob(["notes"]), "more.txt")).rejects.toEqual(new InvalidDocument("tooManyDocuments"));
  });

  it("waits for a send without documents that runs before it deletes, and refuses sends from its call on", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const turn = gate();
    const turnSeen = gate();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST" && String(url).endsWith("/turns")) {
        turnSeen.open();
        await turn.opened;
        return sse([started, event(2, { kind: "turn.completed" })]);
      }
      return oneDocumentPerMessage(url, init);
    });
    const sending = conversation.sendMessage("Hello");
    await turnSeen.opened;
    const deleting = conversation.delete();
    const callsBefore = fetcher.mock.calls.length;
    expect(await conversation.sendMessage("Later")).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    await expect(conversation.addContextualUpdate("Later")).rejects.toEqual(new RequestFailed("aborted"));
    await expect(conversation.prepareDocument(new Blob(["notes"]), "notes.txt")).rejects.toEqual(new RequestFailed("aborted"));
    expect(fetcher.mock.calls.length).toBe(callsBefore);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    turn.open();
    await sending;
    await deleting;
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it("waits for an upload that runs before it deletes, and refuses a preparation still reading capabilities", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const gates = { upload: gate(), reading: gate(), uploadSeen: gate(), readingSeen: gate() };
    let reads = 0;
    fetcher.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/capabilities")) {
        reads += 1;
        if (reads === 2) {
          gates.readingSeen.open();
          await gates.reading.opened;
        }
      }
      if (init?.method === "PUT") {
        gates.uploadSeen.open();
        await gates.upload.opened;
      }
      return oneDocumentPerMessage(url, init);
    });
    const uploading = conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    await gates.uploadSeen.opened;
    const reading = conversation.prepareDocument(new Blob(["notes"]), "late.txt");
    await gates.readingSeen.opened;
    const deleting = conversation.delete();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const methods = () => fetcher.mock.calls.map(([, init]) => init?.method ?? "GET");
    expect(methods()).toEqual(["GET", "PUT", "GET"]);
    gates.upload.open();
    await uploading;
    await deleting;
    gates.reading.open();
    await expect(reading).rejects.toEqual(new RequestFailed("aborted"));
    expect(methods()).toEqual(["GET", "PUT", "GET", "DELETE"]);
  });

  it("waits for a send with documents that runs before it deletes", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const turn = gate();
    const turnSeen = gate();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "POST" && String(url).endsWith("/turns")) {
        turnSeen.open();
        await turn.opened;
        return sse([started, event(2, { kind: "turn.completed" })]);
      }
      return oneDocumentPerMessage(url, init);
    });
    const notes = await conversation.prepareDocument(new Blob(["notes"]), "notes.txt");
    const sending = conversation.sendMessage("Read", { documents: [notes] });
    await turnSeen.opened;
    const deleting = conversation.delete();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
    turn.open();
    await sending;
    await deleting;
    expect(fetcher.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
  });

  it("stops waiting with aborted when the signal of delete aborts, and sends no DELETE", async () => {
    const { fetcher, conversation } = conversationAnswering(() => new Response(null, { status: 204 }));
    const uploadSeen = gate();
    fetcher.mockImplementation(async (url, init) => {
      if (init?.method === "PUT") {
        uploadSeen.open();
        await new Promise(() => undefined);
      }
      return oneDocumentPerMessage(url, init);
    });
    void conversation.prepareDocument(new Blob(["notes"]), "notes.txt").catch(() => undefined);
    await uploadSeen.opened;
    const controller = new AbortController();
    const deleting = conversation.delete(controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await expect(deleting).rejects.toEqual(new RequestFailed("aborted"));
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it("reports a failed Turn with its reason and skips unknown kinds", async () => {
    const { conversation } = conversationAnswering(() =>
      sse([started, event(2, { kind: "tool.progress", name: "x" }), event(3, { kind: "turn.failed", failure: { reason: "modelFailed" } })]),
    );
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "modelFailed", endedBy: "service" });
  });

  it("reports a failed Turn whose reason a newer service added as a model failure", async () => {
    const { conversation } = conversationAnswering(() => sse([started, event(2, { kind: "turn.failed", failure: { reason: "brandNew", detail: "brandNew" } })]));
    expect(await conversation.sendMessage("Hello")).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service" });
    const other = conversationAnswering(() => sse([started, event(2, { kind: "turn.failed", failure: { reason: "modelUnavailable", detail: "stalled" } })]));
    expect(await other.conversation.sendMessage("Hello")).toStrictEqual({ status: "failed", reason: "modelUnavailable", endedBy: "service" });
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
      expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "protocolError", endedBy: "service" });
    }
  });

  it("reports a broken stream when it ends early or breaks, and a lost response when it never starts", async () => {
    const ended = conversationAnswering(() => sse([]));
    expect(await ended.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport" });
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
    expect(await broken.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport" });
    const offline = conversationAnswering(() => Promise.reject(new TypeError("offline")));
    expect(await offline.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "responseLost", endedBy: "transport" });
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
    expect(await refusedThenBroken.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport" });
  });

  it("reports a refused request with its status and code", async () => {
    const { conversation } = conversationAnswering(() => new Response(JSON.stringify({ error: "assistantNotFound" }), { status: 404 }));
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 404, code: "assistantNotFound" });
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
