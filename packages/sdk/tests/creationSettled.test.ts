import { describe, expect, it, vi } from "vitest";
import { entry, json, record, scripted, sentMessageID, sse, started } from "./helpers/scripted.js";

const noContent = () => new Response(null, { status: 204 });

describe("a started Conversation's creation", () => {
  it("ends a creating Turn whose caller throws on its first event, so that a deletion does not wait for it", async () => {
    const { client } = scripted([noContent]);
    const conversation = client.startConversation();
    await expect(
      conversation.sendMessage("Hi", {
        onEvent: () => {
          throw new Error("caller failed");
        },
      }),
    ).rejects.toThrow("caller failed");
    await expect(client.deleteConversation(conversation.conversationID)).resolves.toBeUndefined();
  });

  it("waits for a creating Turn already sent before saying creation settled", async () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            await opened;
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1"}\n\nid: 2\ndata: {"seq":2,"kind":"turn.completed"}\n\n'));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const { client } = scripted([held]);
    const conversation = client.startConversation();
    const sending = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(client.getStatus()).toBeDefined());
    let settled = false;
    const waiting = conversation.creationSettled().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    open();
    await Promise.all([sending, waiting]);
    expect(settled).toBe(true);
  });

  it("waits for the whole creating Turn, its send after a token renewal included, before saying creation settled", async () => {
    let open: () => void = () => undefined;
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const held = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            await opened;
            controller.enqueue(new TextEncoder().encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1"}\n\nid: 2\ndata: {"seq":2,"kind":"turn.completed"}\n\n'));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    let expire: () => void = () => undefined;
    const expired = new Promise<void>((resolve) => {
      expire = resolve;
    });
    const { client, bodies } = scripted([
      async () => {
        await expired;
        return Response.json({ error: "tokenExpired" }, { status: 401 });
      },
      held,
    ]);
    const conversation = client.startConversation();
    const sending = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    let settled = false;
    const waiting = conversation.creationSettled().then(() => {
      settled = true;
    });
    expire();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(settled).toBe(false);
    open();
    await Promise.all([sending, waiting]);
    expect(settled).toBe(true);
  });

  it("abandons a started Conversation: no later Turn claims its creation or carries its queued updates", async () => {
    const { client, bodies } = scripted([() => Response.json({ error: "conversationNotFound" }, { status: 404 })]);
    const conversation = client.startConversation({ contextualUpdates: ["page"] });
    conversation.abandon();
    await conversation.sendMessage("Hi");
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({ message: { text: "Hi" } });
  });

  it("says creation settled once the creating Turn is stored, while its stream still runs", async () => {
    let finish: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const encoder = new TextEncoder();
    const running = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('id: 1\ndata: {"seq":1,"kind":"turn.started","turnID":"t1"}\n\n'));
            await finished;
            controller.enqueue(encoder.encode('id: 2\ndata: {"seq":2,"kind":"turn.completed"}\n\n'));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const { client } = scripted([running]);
    const conversation = client.startConversation();
    const events: string[] = [];
    const sending = conversation.sendMessage("Hi", { onEvent: (event) => events.push(event.kind) });
    await vi.waitFor(() => expect(events).toContain("turn.started"));
    const settled = await Promise.race([conversation.creationSettled().then(() => "settled"), new Promise((resolve) => setTimeout(() => resolve("waiting"), 100))]);
    finish();
    await sending;
    expect(settled).toBe("settled");
  });

  it("takes the updates a creating Turn carried as stored once a read shows the Conversation, posting the next one at once", async () => {
    const { client, urls, bodies } = scripted([
      () => Response.json({ error: "internalError" }, { status: 503 }),
      () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi", messageID: sentMessageID(0) }), entry(2, "t1", { kind: "assistantMessage", text: "Hello", messageID: sentMessageID(0) })])),
      () => new Response(null, { status: 204 }),
      () => sse([started("t2"), { kind: "turn.completed" }]),
    ]);
    const conversation = client.startConversation({ contextualUpdates: ["page"] });
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "failed" });
    await conversation.readHistory();
    await conversation.addContextualUpdate("next");
    await conversation.sendMessage("Again");
    expect(urls.slice(2).map((url) => url.split(" ")[0])).toEqual(["POST", "POST"]);
    expect([JSON.parse(bodies[2] ?? "{}"), JSON.parse(bodies[3] ?? "{}")]).toEqual([{ contextualUpdates: ["next"] }, { message: { text: "Again" } }]);
  });

  it("drops the updates a started Conversation was seeded with once a read shows it stored without a local creating Turn", async () => {
    const { client, bodies } = scripted([
      () => json(record([entry(1, "t1", { kind: "endUserMessage", text: "Hi" })])),
      () => new Response(null, { status: 204 }),
      () => sse([started("t2"), { kind: "turn.completed" }]),
    ]);
    const conversation = client.startConversation({ conversationID: "00000000-0000-4000-8000-0000000000b1", contextualUpdates: ["page"] });
    await conversation.readHistory();
    await conversation.addContextualUpdate("next");
    await conversation.sendMessage("Again");
    expect([JSON.parse(bodies[1] ?? "{}"), JSON.parse(bodies[2] ?? "{}")]).toEqual([{ contextualUpdates: ["next"] }, { message: { text: "Again" } }]);
  });
});
