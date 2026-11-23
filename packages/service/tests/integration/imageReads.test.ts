import { imagePath } from "@wisp-embed/protocol/image";
import { withMessageID } from "../helpers/messageIDs.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { imageFixtures } from "../../../protocol/tests/fixtures/images.js";
import { createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { invoicePNG } from "../helpers/images.js";
import { databaseURL, endUserID, startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL });
const refused = [500, { error: "storedDataIntegrity" }];
const notFound = [404, { error: "imageNotFound" }];

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

async function tokenOf(apiKey: string, assistantID: string, endUser = endUserID): Promise<string> {
  return (await mintSessionToken({ serviceURL: stack.service.url, apiKey, assistantID, endUserID: endUser })).token;
}

async function read(path: string, token: string, headers: Record<string, string> = {}): Promise<[number, unknown, Headers]> {
  const response = await serviceFetch(`${stack.service.url}${path}`, { headers: { authorization: `Bearer ${token}`, ...headers } });
  if ((response.headers.get("content-type") ?? "").startsWith("application/json")) {
    return [response.status, await response.json(), response.headers];
  }
  return [response.status, Buffer.from(await response.arrayBuffer()), response.headers];
}

async function sendBoth(): Promise<string> {
  const images = [new Blob([invoicePNG], { type: "image/png" }), new Blob([imageFixtures.png], { type: "image/png" })];
  expect(await stack.conversation.sendMessage("Two images", { images })).toMatchObject({ status: "completed" });
  return stack.conversation.conversationID;
}

describe("reading an image", () => {
  it("serves the bytes with their type, never cached nor sniffed, to an allowed origin", async () => {
    const conversationID = await sendBoth();
    const [status, bytes, headers] = await read(imagePath(stack.assistant.assistantID, conversationID, 1, 0), await stack.token(), { origin: "https://app.example.com" });
    expect([status, bytes]).toEqual([200, invoicePNG]);
    expect(["content-type", "cache-control", "x-content-type-options"].map((name) => headers.get(name))).toEqual(["image/png", "no-store", "nosniff"]);
  });

  it("answers not found to another End User, Assistant or Organization, and for a position, entry or path no image has", async () => {
    const conversationID = await sendBoth();
    const assistantID = stack.assistant.assistantID;
    const other = await createTestAssistant(stack.service.url, stack.key);
    const elsewhere = await createTestOrganization(stack.service.url, "Elsewhere");
    const elsewhereAssistant = await createTestAssistant(stack.service.url, elsewhere.bootstrapKey.key);
    const outsiders: [string, string][] = [
      [imagePath(assistantID, conversationID, 1, 0), await tokenOf(stack.key, assistantID, "someone-else")],
      [imagePath(other.assistantID, conversationID, 1, 0), await tokenOf(stack.key, other.assistantID)],
      [imagePath(elsewhereAssistant.assistantID, conversationID, 1, 0), await tokenOf(elsewhere.bootstrapKey.key, elsewhereAssistant.assistantID)],
    ];
    for (const [path, token] of outsiders) {
      expect((await read(path, token)).slice(0, 2)).toEqual(notFound);
    }
    const owner = await stack.token();
    const base = `/v1/assistants/${assistantID}/conversations/${conversationID}/images`;
    for (const suffix of ["/1/2", "/2/0", "/9/0", "/0/0", "/01/0", "/1/01", "/x/0", "/1/-1", "/1/1.5"]) {
      expect((await read(`${base}${suffix}`, owner)).slice(0, 2)).toEqual(notFound);
    }
    expect((await read(imagePath(assistantID, "not-a-uuid", 1, 0), owner)).slice(0, 2)).toEqual(notFound);
    expect((await read(`${base}/1/1`, owner)).slice(0, 2)).toEqual([200, Buffer.from(imageFixtures.png)]);
  });
});

describe("an image row moved or altered in PostgreSQL", () => {
  it("is refused when read and for the next Turn, whether swapped, missing or moved from another Conversation, and is removed with its Conversation", async () => {
    const conversationID = await sendBoth();
    const owner = await stack.token();
    const path = (position: number) => imagePath(stack.assistant.assistantID, conversationID, 1, position);
    const rows = (await database.query<{ position: number; content: Buffer }>("SELECT position, content FROM conversation_images WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) ORDER BY position", [conversationID])).rows;
    const [first, second] = rows.map((row) => row.content);
    const setContent = (position: number, content: Buffer | undefined) => database.query("UPDATE conversation_images SET content = $3 WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 1 AND position = $2", [conversationID, position, content]);
    const turn = async () => (await serviceFetch(`${stack.service.url}/v1/assistants/${stack.assistant.assistantID}/conversations/${conversationID}/turns`, {
      method: "POST",
      headers: { authorization: `Bearer ${owner}`, "content-type": "application/json" },
      body: withMessageID(JSON.stringify({ message: { text: "Next" } })),
    })).status;

    await setContent(0, second);
    expect((await read(path(0), owner)).slice(0, 2)).toEqual(refused);
    expect(await turn()).toBe(500);
    await setContent(0, first);

    await database.query("DELETE FROM conversation_images WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND position = 1", [conversationID]);
    expect((await read(path(1), owner)).slice(0, 2)).toEqual(refused);
    expect((await read(path(0), owner)).slice(0, 2)).toEqual([200, invoicePNG]);
    expect(await turn()).toBe(500);
    await database.query("INSERT INTO conversation_images (conversation_key, sequence, position, organization_id, content) SELECT conversation_key, 1, 1, $2, $3 FROM conversations WHERE conversation_id = $1", [conversationID, stack.organization.organizationID, second]);
    expect((await read(path(1), owner)).slice(0, 2)).toEqual([200, Buffer.from(imageFixtures.png)]);

    const another = stack.client.startConversation();
    expect(await another.sendMessage("Elsewhere", { images: [new Blob([invoicePNG], { type: "image/png" }), new Blob([imageFixtures.png], { type: "image/png" })] })).toMatchObject({ status: "completed" });
    await database.query("UPDATE conversation_images SET content = $2 WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) AND sequence = 1 AND position = 0", [another.conversationID, first]);
    expect((await read(imagePath(stack.assistant.assistantID, another.conversationID, 1, 0), owner)).slice(0, 2)).toEqual(refused);

    expect(await turn()).toBe(200);
    const imagesOf = async (conversationKey: string | undefined) => (await database.query("SELECT 1 FROM conversation_images WHERE conversation_key = $1", [conversationKey])).rows.length;
    const keyed = await database.query<{ conversation_key: string }>("SELECT conversation_key FROM conversations WHERE conversation_id = $1", [conversationID]);
    const conversationKey = keyed.rows[0]?.conversation_key;
    expect(await imagesOf(conversationKey)).toBeGreaterThan(0);
    await stack.client.deleteConversation(conversationID);
    expect(await imagesOf(conversationKey)).toBe(0);
  });
});
