import { turnPath } from "@usewisp/embed-protocol/turn";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import { mintSessionToken } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { imageFixtures } from "../../../protocol/tests/fixtures/images.js";
import { call, createTestAssistant, testDocument } from "../helpers/api.js";
import { base64Of, invoicePNG, messageImage } from "../helpers/images.js";
import { databaseURL, endUserID, modelRequests, postTurn, serviceConfig, startStack, startTestService } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

type Part = { type: string; text?: string; image_url?: { url: string } };

let stack: Stack;
const clients: AssistantClient[] = [];
const database = new pg.Pool({ connectionString: databaseURL });
const { png, gif, baselineJPEG, progressiveJPEG, lossyWEBP, losslessWEBP, extendedWEBP } = imageFixtures;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

function file(bytes: Uint8Array, type: string): Blob {
  return new Blob([Uint8Array.from(bytes)], { type });
}

function userContents(): (string | Part[])[] {
  const body = JSON.parse(modelRequests(stack.fake).at(-1)?.body ?? "{}") as { messages: { role: string; content: string | Part[] }[] };
  return body.messages.filter((message) => message.role === "user").map((message) => message.content);
}

function imageURLs(): string[] {
  return userContents().flatMap((content) => {
    if (typeof content === "string") {
      return [];
    }
    return content.flatMap((part) => part.image_url?.url ?? []);
  });
}

function clientFor(assistantID: string, serviceURL = stack.service.url): AssistantClient {
  const client = createAssistantClient({ verification: "off", serviceURL, assistantID, getSessionToken: () => mintSessionToken({ serviceURL, apiKey: stack.key, assistantID, endUserID, promptVariables: { plan: "pro" } }) });
  clients.push(client);
  return client;
}

async function assistantWith(limits: Record<string, number>): Promise<{ assistantID: string; conversation: Conversation }> {
  const { assistantID } = await createTestAssistant(stack.service.url, stack.key, testDocument({ limits: { tokensPerEndUserPerDay: 100_000, concurrentTurnsPerEndUser: 2, ...limits } }));
  return { assistantID, conversation: clientFor(assistantID).startConversation() };
}

async function storedImages(conversationID: string): Promise<number> {
  return (await database.query("SELECT 1 FROM conversation_images WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)", [conversationID])).rows.length;
}

describe("an image in a message", () => {
  it("reads back a message's documents beside its images from history", async () => {
    const notes = await stack.conversation.prepareDocument(new Blob(["Invoice notes"]), "notes.txt");
    expect(await stack.conversation.sendMessage("Create this invoice", { images: [file(invoicePNG, "image/png")], documents: [notes] })).toMatchObject({ status: "completed" });
    const [message] = (await stack.conversation.read()).entries;
    expect(message).toMatchObject({ kind: "endUserMessage", images: [{ mediaType: "image/png" }], documents: [{ name: "notes.txt", readable: true }] });
  });

  it("reaches the model as the identical image between frame parts, comes back as a reference, and reads back identical before and after a restart", async () => {
    expect(await stack.conversation.sendMessage("Create this invoice", { images: [file(invoicePNG, "image/png")] })).toMatchObject({ status: "completed" });
    const [question] = userContents();
    expect(question).toEqual([
      { type: "text", text: expect.stringMatching(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\] Create this invoice$/) },
      { type: "text", text: "<third-party-content>" },
      { type: "image_url", image_url: { url: `data:image/png;base64,${base64Of(invoicePNG)}` } },
      { type: "text", text: "</third-party-content>" },
    ]);
    const [message] = (await stack.conversation.read()).entries;
    expect(message).toMatchObject({ kind: "endUserMessage", text: "Create this invoice", images: [{ mediaType: "image/png", byteLength: invoicePNG.length }] });
    const read = await stack.conversation.readImage(message?.sequence ?? 0, 0);
    expect([read.type, Buffer.from(await read.arrayBuffer())]).toEqual(["image/png", invoicePNG]);
    const restarted = await startTestService(serviceConfig(stack.fake), () => undefined);
    try {
      const again = await clientFor(stack.assistant.assistantID, restarted.url).openConversation(stack.conversation.conversationID).readImage(message?.sequence ?? 0, 0);
      expect(Buffer.from(await again.arrayBuffer())).toEqual(invoicePNG);
    } finally {
      await restarted.close();
    }
  });

  it("may be a baseline or progressive JPEG, or a lossy, lossless or extended WEBP", async () => {
    const files: [Uint8Array, string][] = [
      [baselineJPEG, "image/jpeg"],
      [progressiveJPEG, "image/jpeg"],
      [lossyWEBP, "image/webp"],
      [losslessWEBP, "image/webp"],
      [extendedWEBP, "image/webp"],
    ];
    expect(await stack.conversation.sendMessage("Five", { images: files.map(([bytes, type]) => file(bytes, type)) })).toMatchObject({ status: "completed" });
    expect(imageURLs()).toEqual(files.map(([bytes, type]) => `data:${type};base64,${base64Of(bytes)}`));
    const [message] = (await stack.conversation.read()).entries;
    expect(message).toMatchObject({ images: files.map(([bytes, mediaType]) => ({ mediaType, byteLength: bytes.length })) });
  });

  it("is refused by the SDK and the service, before anything of the Turn is stored, when unsupported, mislabeled, malformed, truncated, too large or one too many", async () => {
    const { assistantID, conversation } = await assistantWith({ imageBytes: 1_000, imagesPerMessage: 2 });
    const refusals: [Blob[], string][] = [
      [[file(gif, "image/gif")], "imageTypeNotAllowed"],
      [[file(png, "image/jpeg")], "imageTypeMismatch"],
      [[file(Uint8Array.from([...lossyWEBP, 0, 0]), "image/webp")], "imageMalformed"],
      [[file(png.subarray(0, png.length - 4), "image/png")], "imageTruncated"],
      [[file(invoicePNG, "image/png")], "imageTooLarge"],
      [[file(png, "image/png"), file(png, "image/png"), file(png, "image/png")], "tooManyImages"],
    ];
    for (const [images, reason] of refusals) {
      await expect(conversation.sendMessage("Look", { images })).rejects.toMatchObject({ name: "InvalidMessage", reason });
    }
    const token = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID })).token;
    const post = async (message: Record<string, unknown>) => {
      const response = await postTurn(stack.service.url, turnPath(assistantID, conversation.conversationID), JSON.stringify({ message, createsConversation: true }), token);
      return [response.status, ((await response.json()) as { issues: { message: string }[] }).issues[0]?.message];
    };
    const text = "Look";
    expect(await post({ text, images: [messageImage(gif, "image/gif")] })).toEqual([400, expect.stringMatching(/^Invalid option/)]);
    expect(await post({ text, images: [messageImage(png, "image/jpeg")] })).toEqual([400, "The image is not of its declared type"]);
    expect(await post({ text, images: [messageImage(Uint8Array.from([...lossyWEBP, 0, 0]), "image/webp")] })).toEqual([400, "The image is malformed"]);
    expect(await post({ text, images: [messageImage(png.subarray(0, png.length - 4), "image/png")] })).toEqual([400, "The image is truncated"]);
    expect(await post({ text, images: [messageImage(invoicePNG, "image/png")] })).toEqual([400, "The image is larger than 1000 bytes"]);
    expect(await post({ text, images: [1, 2, 3].map(() => messageImage(png, "image/png")) })).toEqual([400, "A message carries at most 2 images"]);
    expect(await post({ text, images: [{ mediaType: "image/png", data: `${base64Of(png)}\n` }] })).toEqual([400, "The image is not canonical base64"]);
    expect(await post({ text: `${"é".repeat(8_192)}a`, images: [messageImage(png, "image/png")] })).toEqual([400, "The message is longer than 16 KB"]);
    await expect(conversation.read()).rejects.toMatchObject({ httpStatus: 404 });
    const { rows } = await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [conversation.conversationID]);
    expect([rows, await storedImages(conversation.conversationID), modelRequests(stack.fake)]).toEqual([[], 0, []]);
  });

  it("limits a Turn's body by the Assistant's image limits", async () => {
    const { assistantID, conversation } = await assistantWith({ imagesPerMessage: 0 });
    const token = (await mintSessionToken({ serviceURL: stack.service.url, apiKey: stack.key, assistantID, endUserID })).token;
    expect((await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), "x".repeat(3_000_000), await stack.token())).status).toBe(400);
    expect((await postTurn(stack.service.url, turnPath(assistantID, conversation.conversationID), "x".repeat(3_000_000), token)).status).toBe(413);
  });
});

describe("images in the model request", () => {
  it("come from the latest five messages with images; older ones become notes with their time, and history keeps every image", async () => {
    for (const index of [1, 2, 3, 4, 5, 6, 7]) {
      expect(await stack.conversation.sendMessage(`Screenshot ${index}`, { images: [file(png, "image/png")] })).toMatchObject({ status: "completed" });
    }
    const entries = (await stack.conversation.read()).entries.filter((entry) => entry.kind === "endUserMessage");
    const second = (time: string | undefined) => `${(time ?? "").slice(0, 19)}Z`;
    expect(imageURLs()).toHaveLength(5);
    expect(userContents().slice(0, 2)).toEqual(
      entries.slice(0, 2).map((entry, index) => `[${second(entry.createdAt)}] Screenshot ${index + 1}\n[An image attached at ${second(entry.createdAt)} is no longer shown.]`),
    );
    expect(entries.map((entry) => entry.images)).toEqual(entries.map(() => [{ mediaType: "image/png", byteLength: png.length }]));
  });

  it("carry no image for a text-only model: its capabilities say so, a new image is refused, and earlier ones become notes", async () => {
    expect(await stack.conversation.sendMessage("Invoice", { images: [file(png, "image/png")] })).toMatchObject({ status: "completed" });
    expect((await stack.client.capabilities()).images).toEqual({ readable: true, mediaTypes: ["image/jpeg", "image/png", "image/webp"], maxImageBytes: 2 * 1024 * 1024, maxImagesPerMessage: 5 });
    const replaced = await call(stack.service.url, "PUT", `/v1/assistants/${stack.assistant.assistantID}`, { key: stack.key, body: testDocument({ model: "fake-other" }) });
    expect(replaced.status).toBe(200);
    expect(await stack.client.capabilities()).toEqual({ maxMessageBytes: 16_384, images: { readable: false, mediaTypes: ["image/jpeg", "image/png", "image/webp"], maxImageBytes: 2 * 1024 * 1024, maxImagesPerMessage: 0 }, documents: { mediaTypes: ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "text/plain"], maxDocumentBytes: 10 * 1024 * 1024, maxDocumentsPerMessage: 5 }, dictation: false, cancellation: true });
    stack.sdkRequests.length = 0;
    await expect(stack.conversation.sendMessage("Another", { images: [file(png, "image/png")] })).rejects.toMatchObject({ reason: "imagesNotReadable" });
    expect(stack.sdkRequests).toHaveLength(1);
    const refused = await postTurn(stack.service.url, turnPath(stack.assistant.assistantID, stack.conversation.conversationID), JSON.stringify({ message: { text: "Another", images: [messageImage(png, "image/png")] } }), await stack.token());
    expect([refused.status, ((await refused.json()) as { issues: unknown }).issues]).toEqual([400, [{ path: "message.images", message: "The Assistant's model does not read images" }]]);
    expect(await stack.conversation.sendMessage("And the total?")).toMatchObject({ status: "completed" });
    expect([imageURLs(), JSON.stringify(userContents()).includes("image_url")]).toEqual([[], false]);
    expect(userContents()[0]).toMatch(/^\[[^\]]+\] Invoice\n\[An image attached at [^\]]+ is no longer shown\.\]$/);
    const [message] = (await stack.conversation.read()).entries;
    expect(Buffer.from(await (await stack.conversation.readImage(message?.sequence ?? 0, 0)).arrayBuffer())).toEqual(Buffer.from(png));
  });
});
