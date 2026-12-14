import { documentPath } from "@usewisp/embed-protocol/document";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { startStack } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

describe("document uploads", () => {
  it("refuses an upload over the Assistant's limit, a name it cannot store and more than 20 unsent documents", async () => {
    const { assistant, service, conversation } = stack;
    const token = await stack.token();
    const put = (documentID: string, name: string, bytes: Uint8Array) =>
      serviceFetch(
        `${service.url}${documentPath(assistant.assistantID, conversation.conversationID, documentID)}`,
        {
          method: "PUT",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/octet-stream",
            "x-document-name": encodeURIComponent(name),
          },
          body: Uint8Array.from(bytes),
        },
      );
    expect(
      (
        await put(
          crypto.randomUUID(),
          "big.txt",
          new Uint8Array(10 * 1024 * 1024 + 1).fill(0x61),
        )
      ).status,
    ).toBe(413);
    expect(
      (await put(crypto.randomUUID(), "\u0000.txt", Buffer.from("x"))).status,
    ).toBe(400);
    expect(
      (await put(crypto.randomUUID(), `${" ".repeat(300)}padded.txt`, Buffer.from("x"))).status,
    ).toBe(400);
    expect(
      (await put(crypto.randomUUID(), `${"€".repeat(83)}ab.txt`, Buffer.from("x"))).status,
    ).toBe(201);
    for (let index = 1; index < 20; index += 1) {
      expect(
        (
          await put(
            crypto.randomUUID(),
            `n${index}.txt`,
            Buffer.from(`note ${index}`),
          )
        ).status,
      ).toBe(201);
    }
    const refused = await put(
      crypto.randomUUID(),
      "one-more.txt",
      Buffer.from("x"),
    );
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "tooManyUnsentDocuments" });
  }, 120_000);

  it("answers the same description for the same document ID", async () => {
    const { assistant, service } = stack;
    const client = createAssistantClient({
      serviceURL: service.url,
      assistantID: assistant.assistantID,
      verification: "off",
      getSessionToken: () =>
        mintSessionToken({
          serviceURL: service.url,
          apiKey: stack.key,
          assistantID: assistant.assistantID,
          endUserID: "replayer",
          promptVariables: { plan: "pro" },
        }),
    });
    try {
      const conversation = client.startConversation();
      const token = (
        await mintSessionToken({
          serviceURL: service.url,
          apiKey: stack.key,
          assistantID: assistant.assistantID,
          endUserID: "replayer",
          promptVariables: { plan: "pro" },
        })
      ).token;
      const documentID = crypto.randomUUID();
      const put = () =>
        serviceFetch(
          `${service.url}${documentPath(assistant.assistantID, conversation.conversationID, documentID)}`,
          {
            method: "PUT",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/octet-stream",
              "x-document-name": "a.txt",
            },
            body: Buffer.from("first"),
          },
        );
      const first = await put();
      expect(first.status).toBe(201);
      const again = await put();
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual(await first.json());
    } finally {
      client.close();
    }
  }, 60_000);
});
