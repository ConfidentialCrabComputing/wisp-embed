import { afterEach, describe, expect, it, vi } from "vitest";
import { createConversation } from "../src/conversation.js";
import type { Conversation } from "../src/conversation.js";

const opened: Conversation[] = [];

afterEach(() => {
  for (const conversation of opened.splice(0)) {
    conversation.close();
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

function conversationAnswering(response: () => Response | Promise<Response>) {
  const fetcher = vi.fn<typeof fetch>(async () => response());
  const conversation = createConversation({ serviceURL: "https://embed.example/", assistantID: "a b", getSessionToken, fetch: fetcher });
  opened.push(conversation);
  return { fetcher, conversation };
}

describe("createConversation", () => {
  it("posts the message to the Assistant's Turn route and reports events until completed", async () => {
    const { fetcher, conversation } = conversationAnswering(() => sse([event(1, { kind: "text.delta", text: "Hi" }), event(2, { kind: "turn.completed" })]));
    const onEvent = vi.fn();
    expect(await conversation.sendMessage("Hello", { onEvent })).toEqual({ status: "completed" });
    expect(onEvent.mock.calls.map(([received]) => received)).toEqual([
      { seq: 1, kind: "text.delta", text: "Hi" },
      { seq: 2, kind: "turn.completed" },
    ]);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe("https://embed.example/v1/assistants/a%20b/turns");
    expect(init).toMatchObject({ method: "POST", credentials: "omit", body: JSON.stringify({ message: { text: "Hello" } }) });
    expect(init?.headers).toEqual({ authorization: "Bearer wst_test", "content-type": "application/json", accept: "text/event-stream" });
  });

  it("reports a failed Turn with its reason and skips unknown kinds", async () => {
    const { conversation } = conversationAnswering(() =>
      sse([event(1, { kind: "tool.call", name: "x" }), event(2, { kind: "turn.failed", failure: { reason: "modelFailed" } })]),
    );
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "modelFailed" });
  });

  it("treats broken numbering, a mismatched id, bad JSON or a malformed known event as a protocol error", async () => {
    const streams: Frame[][] = [
      [event(2, { kind: "text.delta", text: "a" }), event(2, { kind: "turn.completed" })],
      [{ eventID: "9", data: { seq: 1, kind: "turn.completed" } }],
      [{ data: { seq: 1, kind: "turn.completed" } }],
      [{ eventID: "1", data: "not json" }],
      [event(1, { kind: "text.delta" })],
    ];
    for (const frames of streams) {
      const { conversation } = conversationAnswering(() => sse(frames));
      expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "protocolError" });
    }
  });

  it("reports a lost connection when the stream ends early, breaks or never starts", async () => {
    const ended = conversationAnswering(() => sse([event(1, { kind: "text.delta", text: "a" })]));
    expect(await ended.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "connectionLost" });
    const broken = conversationAnswering(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"text.delta","text":"a"}\n\n'));
              controller.error(new Error("reset"));
            },
          }),
        ),
    );
    expect(await broken.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "connectionLost" });
    const offline = conversationAnswering(() => Promise.reject(new TypeError("offline")));
    expect(await offline.conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "connectionLost" });
  });

  it("reports a refused request with its status and never reads its body", async () => {
    const { conversation } = conversationAnswering(() => new Response(JSON.stringify({ error: "assistantNotFound" }), { status: 404 }));
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "failed", reason: "requestRejected", httpStatus: 404 });
  });

  it("lets an error thrown by onEvent reach the caller", async () => {
    const { conversation } = conversationAnswering(() => sse([event(1, { kind: "turn.completed" })]));
    await expect(
      conversation.sendMessage("Hello", {
        onEvent: () => {
          throw new Error("handler bug");
        },
      }),
    ).rejects.toThrow("handler bug");
  });

  it("uses the global fetch by default", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(sse([event(1, { kind: "turn.completed" })]));
    const conversation = createConversation({ serviceURL: "https://embed.example", assistantID: "a", getSessionToken });
    opened.push(conversation);
    expect(await conversation.sendMessage("Hello")).toEqual({ status: "completed" });
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
