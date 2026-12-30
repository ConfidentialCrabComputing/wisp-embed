import { describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { json, record, scripted, sse, started, toolCall } from "./helpers/scripted.js";

const completed = (text: string) => [{ kind: "text.delta", text }, { kind: "turn.completed" }];
const roundEnd = { kind: "turn.toolResultsRequired" };
const refused = (status: number, error: string) => () => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });
const sent = (bodies: string[]) => bodies.map((body) => JSON.parse(body) as Record<string, unknown>);

describe("a Conversation started in the SDK", () => {
  it("gets its id from crypto.randomUUID without a request, and its first Turn creates it, later ones do not", async () => {
    const random = vi.spyOn(crypto, "randomUUID");
    const { client, bodies, urls } = scripted([() => sse([started("t1"), ...completed("One")]), () => sse([started("t2"), ...completed("Two")])]);
    const conversation = client.startConversation();
    expect([random.mock.results.at(-1)?.value, bodies]).toEqual([conversation.conversationID, []]);
    expect(await conversation.sendMessage("First")).toEqual({ status: "completed", text: "One" });
    expect(await conversation.sendMessage("Second")).toEqual({ status: "completed", text: "Two" });
    expect(sent(bodies)).toEqual([{ message: { text: "First" }, createsConversation: true }, { message: { text: "Second" } }]);
    expect(urls[0]).toContain(`/conversations/${conversation.conversationID}/turns`);
  });

  it("keeps claiming creation after a refused, failed or unanswered first Turn", async () => {
    const { client, bodies } = scripted([refused(409, "turnInProgress"), refused(503, "unavailable"), () => sse([started("t1"), ...completed("In")])]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("One")).toMatchObject({ status: "failed" });
    expect(await conversation.sendMessage("Two")).toMatchObject({ status: "failed" });
    expect(await conversation.sendMessage("Three")).toEqual({ status: "completed", text: "In" });
    expect(sent(bodies).map((body) => body.createsConversation)).toEqual([true, true, true]);
  });

  it("stops claiming creation once its Turn started, before the caller's callback runs, even when that callback throws", async () => {
    const { client, bodies } = scripted([() => sse([started("t1"), ...completed("One")]), () => sse([started("t2"), ...completed("Two")])]);
    const conversation = client.startConversation();
    const seen: unknown[] = [];
    const onEvent = (event: { kind: string }) => {
      if (event.kind === "turn.started") {
        seen.push(sent(bodies).length);
        throw new Error("caller failed");
      }
    };
    await conversation.sendMessage("One", { onEvent }).catch(() => undefined);
    await conversation.sendMessage("Two");
    expect(seen).toEqual([1]);
    expect(sent(bodies).map((body) => body.createsConversation)).toEqual([true, undefined]);
  });

  it("stops claiming creation after a successful read, never after a failed one, and shares that state with a handle opened on the same id", async () => {
    const { client, bodies } = scripted([refused(404, "conversationNotFound"), () => sse([started("t1"), ...completed("One")]), () => json(record([])), () => sse([started("t2"), ...completed("Two")])]);
    const conversation = client.startConversation();
    await expect(conversation.read()).rejects.toMatchObject({ httpStatus: 404 });
    expect(await client.openConversation(conversation.conversationID).sendMessage("One")).toEqual({ status: "completed", text: "One" });
    const other = client.startConversation();
    await other.read();
    await other.sendMessage("Two");
    expect(sent(bodies.filter((body) => body !== "")).map((body) => body.createsConversation)).toEqual([true, undefined]);
  });

  it("never recreates a Conversation deleted after a first Turn whose answer was lost, even when the deletion's answer is lost too", async () => {
    const lost = () => new Response("lost", { status: 502 });
    const { client, bodies } = scripted([lost, lost, refused(404, "conversationNotFound")]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("One")).toMatchObject({ status: "failed" });
    await expect(client.deleteConversation(conversation.conversationID)).rejects.toMatchObject({ httpStatus: 502 });
    expect(await conversation.sendMessage("Again")).toMatchObject({ status: "failed", httpStatus: 404 });
    expect(sent(bodies.filter((body) => body !== "")).map((body) => body.createsConversation)).toEqual([true, undefined]);
  });

  it("waits, to delete a Conversation, until a creating Turn already sent has started", async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const encoder = new TextEncoder();
    const held = () =>
      new Response(
        new ReadableStream({
          start: async (controller) => {
            await gate;
            controller.enqueue(encoder.encode(`id: 1\ndata: ${JSON.stringify({ seq: 1, ...started("t1") })}\n\nid: 2\ndata: ${JSON.stringify({ seq: 2, kind: "turn.completed" })}\n\n`));
            controller.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const { client, urls } = scripted([held, noContent]);
    const conversation = client.startConversation();
    const sending = conversation.sendMessage("Hi");
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    const deleting = client.deleteConversation(conversation.conversationID);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(urls).toHaveLength(1);
    open();
    await Promise.all([sending, deleting]);
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["POST", "DELETE"]);
  });

  it("shares and drops the creation claim whatever the case the id is written in", async () => {
    const { client, bodies } = scripted([refused(503, "unavailable"), refused(503, "unavailable"), noContent, refused(404, "conversationNotFound")]);
    const conversation = client.startConversation();
    const shouted = conversation.conversationID.toUpperCase();
    expect(await client.openConversation(shouted).sendMessage("One")).toMatchObject({ status: "failed" });
    expect(await conversation.sendMessage("Two")).toMatchObject({ status: "failed" });
    await client.deleteConversation(shouted);
    await conversation.sendMessage("Three");
    expect(sent(bodies.filter((body) => body !== "")).map((body) => body.createsConversation)).toEqual([true, true, undefined]);
  });

  it("starts a Conversation under an id the caller chose, claiming its creation, and refuses an id that is not a new UUID", async () => {
    const { client, bodies } = scripted([() => sse([started("t1"), ...completed("One")])]);
    const chosen = "0F8FAD5B-D9CB-469F-A165-70867728950E";
    const conversation = client.startConversation({ conversationID: chosen });
    expect(conversation.conversationID).toBe(chosen.toLowerCase());
    expect(() => client.startConversation({ conversationID: chosen })).toThrow(RangeError);
    expect(() => client.startConversation({ conversationID: "not-a-uuid" })).toThrow(RangeError);
    await conversation.sendMessage("One");
    expect(sent(bodies).map((body) => body.createsConversation)).toEqual([true]);
  });

  it("never claims creation for an id it did not start, and not again after deleting its Conversation", async () => {
    const { client, bodies } = scripted([() => sse([started("t1"), ...completed("One")]), noContent, refused(404, "conversationNotFound"), refused(404, "conversationNotFound")]);
    const conversation = client.startConversation();
    await conversation.sendMessage("One");
    await client.deleteConversation(conversation.conversationID);
    expect(await conversation.sendMessage("Again")).toMatchObject({ status: "failed", httpStatus: 404 });
    expect(await client.openConversation("00000000-0000-4000-8000-000000000000").sendMessage("Elsewhere")).toMatchObject({ status: "failed", httpStatus: 404 });
    expect(sent(bodies.filter((body) => body !== "")).map((body) => body.createsConversation)).toEqual([true, undefined, undefined]);
  });

  it("deletes itself after its creating Turn, and resolves for a started Conversation that nothing stored", async () => {
    const { client, bodies, urls } = scripted([() => sse([started("t1"), ...completed("One")]), noContent, refused(404, "conversationNotFound")]);
    const stored = client.startConversation();
    await stored.sendMessage("One");
    await stored.delete();
    const unstored = client.startConversation();
    await unstored.delete();
    expect(await unstored.sendMessage("Later")).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(urls.filter((url) => url.startsWith("DELETE")).map((url) => url.split("/").at(-1))).toEqual([stored.conversationID, unstored.conversationID]);
    expect(sent(bodies.filter((body) => body !== "")).map((body) => body.createsConversation)).toEqual([true]);
  });

  it("lets a send with an image asked for before its deletion create the Conversation with its Contextual Updates", async () => {
    const capabilities = () => json({ maxMessageBytes: 16_384, images: { readable: true, mediaTypes: ["image/png"], maxImageBytes: 2_097_152, maxImagesPerMessage: 5 }, dictation: false });
    const { client, bodies, urls } = scripted([capabilities, () => sse([started("t1"), ...completed("One")]), noContent]);
    const conversation = client.startConversation({ contextualUpdates: ["Opened the form"] });
    const sending = conversation.sendMessage("One", { images: [new Blob([Uint8Array.from(imageFixtures.png)], { type: "image/png" })] });
    await conversation.delete();
    expect(await sending).toMatchObject({ status: "completed" });
    expect(sent(bodies.filter((body) => body !== ""))).toMatchObject([{ createsConversation: true, contextualUpdates: ["Opened the form"] }]);
    expect(urls.at(-1)).toMatch(/^DELETE /);
  });

  it("ends the handle even when its deletion fails, and deletes on a second call", async () => {
    const { client, urls } = scripted([refused(503, "unavailable"), noContent]);
    const conversation = client.startConversation();
    await expect(conversation.delete()).rejects.toMatchObject({ httpStatus: 503 });
    expect(await conversation.sendMessage("One")).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    await conversation.delete();
    expect(urls.map((url) => url.split(" ")[0])).toEqual(["DELETE", "DELETE"]);
  });

  it("drops the Contextual Updates a started Conversation kept, so a handle opened later stores one at once", async () => {
    const { client, urls } = scripted([refused(503, "unavailable"), noContent]);
    const conversation = client.startConversation({ contextualUpdates: ["Opened the form"] });
    await expect(conversation.delete()).rejects.toMatchObject({ httpStatus: 503 });
    await client.openConversation(conversation.conversationID).addContextualUpdate("Filled the amount");
    expect(urls.at(-1)).toMatch(/^POST .*\/contextual-updates$/);
  });

  it("rejects a deletion that fails for another reason than a missing Conversation", async () => {
    const { client } = scripted([refused(503, "unavailable")]);
    await expect(client.startConversation().delete()).rejects.toMatchObject({ httpStatus: 503, code: "unavailable" });
  });

  it("sends the results Turn of a round without the creation claim its started message Turn already used", async () => {
    const { client, bodies } = scripted([() => sse([started("t1"), toolCall, roundEnd]), () => sse([started("t2"), ...completed("Done")])]);
    client.registerTool("getBalance", () => ({ balance: 1 }));
    expect(await client.startConversation().sendMessage("Balance?")).toEqual({ status: "completed", text: "Done" });
    expect(sent(bodies).map((body) => [Object.keys(body)[0], body.createsConversation])).toEqual([
      ["message", true],
      ["toolResults", undefined],
    ]);
  });
});

describe("Contextual Updates before the Conversation is stored", () => {
  it("are kept locally, validated one by one, the latest ten, and lead the first Turn's own", async () => {
    const { client, bodies } = scripted([() => sse([started("t1"), ...completed("Seen")])]);
    const conversation = client.startConversation({ contextualUpdates: Array.from({ length: 11 }, (_unused, index) => `start ${index}`) });
    expect(await conversation.addContextualUpdate("added")).toBeUndefined();
    expect(bodies).toEqual([]);
    await conversation.sendMessage("Hi", { contextualUpdates: ["own"] });
    expect(sent(bodies)[0]?.contextualUpdates).toEqual([...Array.from({ length: 8 }, (_unused, index) => `start ${index + 3}`), "added", "own"]);
  });

  it("stay queued after a Turn that was not accepted, and are dropped once one is", async () => {
    const { client, bodies } = scripted([refused(409, "turnInProgress"), () => sse([started("t1"), ...completed("In")]), () => sse([started("t2"), ...completed("Next")]), noContent]);
    const conversation = client.startConversation({ contextualUpdates: ["page"] });
    await conversation.sendMessage("One");
    await conversation.sendMessage("Two");
    await conversation.sendMessage("Three");
    await conversation.addContextualUpdate("after");
    expect(sent(bodies).map((body) => body.contextualUpdates)).toEqual([["page"], ["page"], undefined, ["after"]]);
  });

  it("stay queued, with the creation claim, after a first Turn aborted or whose stream broke before it started", async () => {
    const broken = () => new Response(new ReadableStream({ start: (controller) => controller.error(new Error("reset")) }), { headers: { "content-type": "text/event-stream" } });
    const { client, bodies } = scripted([broken, refused(404, "conversationNotFound"), () => sse([started("t1"), ...completed("In")])]);
    const conversation = client.startConversation({ contextualUpdates: ["page"] });
    const aborted = new AbortController();
    aborted.abort();
    expect(await conversation.sendMessage("Never sent", { signal: aborted.signal })).toMatchObject({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(await conversation.sendMessage("Broken")).toEqual({ status: "failed", reason: "streamBroken", endedBy: "transport" });
    expect(await conversation.sendMessage("Again")).toEqual({ status: "completed", text: "In" });
    expect(sent(bodies.filter((body) => body !== "")).map((body) => [body.createsConversation, body.contextualUpdates])).toEqual([
      [true, ["page"]],
      [true, ["page"]],
    ]);
  });

  it("queue behind a send already waiting, so they ride with the Turn after it", async () => {
    const { client, bodies } = scripted([refused(503, "unavailable"), () => sse([started("t1"), ...completed("In")])]);
    const conversation = client.startConversation();
    const first = conversation.sendMessage("One");
    const added = conversation.addContextualUpdate("later");
    const second = conversation.sendMessage("Two");
    await Promise.all([first, added, second]);
    expect(sent(bodies).map((body) => body.contextualUpdates)).toEqual([undefined, ["later"]]);
  });
});
