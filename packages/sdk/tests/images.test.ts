import { afterEach, describe, expect, it, vi } from "vitest";
import { imageFixtures } from "../../protocol/tests/fixtures/images.js";
import { createAssistantClient } from "../src/client.js";
import { graceMs } from "../src/toolRound.js";
import { cancelled, hanging } from "./helpers/handlers.js";
import { json, scripted, sse, started, toolCall } from "./helpers/scripted.js";
import { sealedFetch } from "./helpers/sealedFetch.js";
import { advance } from "./helpers/realTime.js";

const capabilities = (images: Partial<{ readable: boolean; maxImageBytes: number; maxImagesPerMessage: number }> = {}) => () =>
  json({ maxMessageBytes: 16_384, images: { readable: true, mediaTypes: ["image/jpeg", "image/png", "image/webp"], maxImageBytes: 2_097_152, maxImagesPerMessage: 5, ...images }, dictation: false });
const completed = (turnID: string, text: string) => () => sse([started(turnID), { kind: "text.delta", text }, { kind: "turn.completed" }]);
const roundEnd = { kind: "turn.toolResultsRequired" };
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const file = (bytes: Uint8Array, type: string) => new Blob([Uint8Array.from(bytes)], { type });
const { png, baselineJPEG, lossyWEBP, gif } = imageFixtures;

afterEach(() => {
  vi.useRealTimers();
});

describe("images in a message", () => {
  it("are checked against the Assistant's capabilities, then sent as base64 beside the text", async () => {
    const { bodies, urls, conversation } = scripted([capabilities(), completed("t1", "Seen")]);
    const images = [file(png, "image/png"), file(baselineJPEG, "image/jpeg"), file(lossyWEBP, "image/webp")];
    expect(await conversation.sendMessage("Create this invoice", { images })).toEqual({ status: "completed", text: "Seen" });
    expect(urls).toEqual(["GET https://embed.example/v1/assistants/a/capabilities", "POST https://embed.example/v1/assistants/a/conversations/c/turns"]);
    expect(JSON.parse(bodies[1] ?? "")).toEqual({
      message: {
        text: "Create this invoice",
        images: [
          { mediaType: "image/png", data: base64(png) },
          { mediaType: "image/jpeg", data: base64(baselineJPEG) },
          { mediaType: "image/webp", data: base64(lossyWEBP) },
        ],
      },
    });
  });

  it("are refused with a typed error, and no Turn is sent, when the service would refuse them", async () => {
    const cases: [ReturnType<typeof capabilities>, Blob[], { reason: string; imageIndex?: number }][] = [
      [capabilities({ readable: false, maxImagesPerMessage: 0 }), [file(png, "image/png")], { reason: "imagesNotReadable" }],
      [capabilities({ maxImagesPerMessage: 1 }), [file(png, "image/png"), file(png, "image/png")], { reason: "tooManyImages" }],
      [capabilities(), [file(png, "image/png"), file(gif, "image/gif")], { reason: "imageTypeNotAllowed", imageIndex: 1 }],
      [capabilities({ maxImageBytes: 100 }), [file(png, "image/png")], { reason: "imageTooLarge", imageIndex: 0 }],
      [capabilities(), [file(png, "image/jpeg")], { reason: "imageTypeMismatch", imageIndex: 0 }],
      [capabilities(), [file(gif, "image/png")], { reason: "imageTypeMismatch", imageIndex: 0 }],
      [capabilities(), [file(png.subarray(0, png.length - 4), "image/png")], { reason: "imageTruncated", imageIndex: 0 }],
      [capabilities(), [file(Uint8Array.from([...lossyWEBP, 0, 0]), "image/webp")], { reason: "imageMalformed", imageIndex: 0 }],
    ];
    for (const [answer, images, refusal] of cases) {
      const { urls, conversation } = scripted([answer]);
      await expect(conversation.sendMessage("Look", { images })).rejects.toMatchObject({ name: "InvalidMessage", ...refusal });
      expect(urls).toEqual(["GET https://embed.example/v1/assistants/a/capabilities"]);
    }
  });

  it("refuse a text of 16,385 bytes before any request, and report a failed capabilities read as the send's outcome", async () => {
    const { urls, bodies, conversation } = scripted([() => new Response(null, { status: 503 }), completed("t1", "Long")]);
    await expect(conversation.sendMessage(`${"é".repeat(8_192)}a`)).rejects.toMatchObject({ name: "InvalidMessage", reason: "textTooLong" });
    expect(urls).toEqual([]);
    expect(await conversation.sendMessage("Look", { images: [file(png, "image/png")] })).toEqual({ status: "failed", reason: "refused", endedBy: "service", httpStatus: 503 });
    expect(urls).toHaveLength(1);
    expect(await conversation.sendMessage("é".repeat(8_192))).toEqual({ status: "completed", text: "Long" });
    expect(JSON.parse(bodies[1] ?? "")).toEqual({ message: { text: "é".repeat(8_192) } });
  });

  it("stop nothing when refused; once checked they stop the running round, and a message sent meanwhile still comes after them", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([
      () => sse([started("t1"), toolCall, roundEnd]),
      capabilities(),
      capabilities(),
      completed("t2", "Stopped"),
      completed("t3", "Seen"),
      completed("t4", "After"),
    ]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    await expect(conversation.sendMessage("Bad", { images: [file(gif, "image/gif")] })).rejects.toMatchObject({ reason: "imageTypeNotAllowed" });
    expect(signals[0]?.aborted).toBe(false);
    const images = [file(png, "image/png")];
    const withImage = conversation.sendMessage("Good", { images });
    images.length = 0;
    expect(signals[0]?.aborted).toBe(false);
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    const after = conversation.sendMessage("After");
    await advance(graceMs);
    expect([await first, await withImage, await after]).toEqual([
      { status: "completed", text: "Stopped" },
      { status: "completed", text: "Seen" },
      { status: "completed", text: "After" },
    ]);
    expect(bodies.filter((body) => body !== "").map((body) => JSON.parse(body) as unknown)).toEqual([
      { message: { text: "A" } },
      { toolResults: { turnID: "t1", results: [{ callID: "c1", outcome: cancelled }] } },
      { message: { text: "Good", images: [{ mediaType: "image/png", data: base64(png) }] } },
      { message: { text: "After" } },
    ]);
  });

  it("keep the order they were sent in when a text is sent while their checks run, the text stopping the round at once", async () => {
    vi.useFakeTimers();
    const { client, bodies, conversation } = scripted([() => sse([started("t1"), toolCall, roundEnd]), capabilities(), completed("t2", "Stopped"), completed("t3", "Seen"), completed("t4", "After")]);
    const signals: AbortSignal[] = [];
    client.registerTool("getBalance", hanging(signals));
    const first = conversation.sendMessage("A");
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const withImage = conversation.sendMessage("Good", { images: [file(png, "image/png")] });
    const after = conversation.sendMessage("After");
    expect(signals[0]?.aborted).toBe(true);
    await advance(graceMs);
    await Promise.all([first, withImage, after]);
    expect(bodies.filter((body) => body !== "").map((body) => (JSON.parse(body) as { message?: { text: string } }).message?.text)).toEqual(["A", undefined, "Good", "After"]);
  });
});

describe("an image message stopped", () => {
  it("before it is sent sends nothing, and while the capabilities are read ends at once", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn<typeof fetch>((input, init) => {
      urls.push(String(input));
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
    });
    const client = createAssistantClient({ serviceURL: "http://127.0.0.1:8787", assistantID: "a", getSessionToken: async () => ({ token: "wst_test", expiresIn: 900 }), fetch: sealedFetch(fetcher), verification: "off" });
    const conversation = client.openConversation("c");
    const images = [file(png, "image/png")];
    expect(await conversation.sendMessage("Look", { images, signal: AbortSignal.abort() })).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    expect(urls).toEqual([]);
    const controller = new AbortController();
    const pending = conversation.sendMessage("Look", { images, signal: controller.signal });
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    controller.abort();
    expect(await pending).toEqual({ status: "failed", reason: "aborted", endedBy: "client" });
    client.close();
  });
});

describe("reading", () => {
  it("gives the Assistant's capabilities, and an image of the history as a file of its type", async () => {
    const { client, urls, conversation } = scripted([capabilities({ readable: false }), () => new Response(Uint8Array.from(png), { headers: { "content-type": "image/png" } })]);
    expect(await client.capabilities()).toMatchObject({ maxMessageBytes: 16_384, images: { readable: false } });
    const image = await conversation.readImage(3, 1);
    expect([image.type, new Uint8Array(await image.arrayBuffer())]).toEqual(["image/png", png]);
    expect(urls.at(-1)).toBe("GET https://embed.example/v1/assistants/a/conversations/c/images/3/1");
  });

  it("refuses an image answered with another type, and reports a missing one", async () => {
    const { conversation } = scripted([() => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } })]);
    await expect(conversation.readImage(1, 0)).rejects.toMatchObject({ reason: "protocolError" });
    const missing = scripted([() => new Response(JSON.stringify({ error: "imageNotFound" }), { status: 404 })]);
    await expect(missing.conversation.readImage(1, 9)).rejects.toMatchObject({ reason: "refused", httpStatus: 404 });
  });
});
