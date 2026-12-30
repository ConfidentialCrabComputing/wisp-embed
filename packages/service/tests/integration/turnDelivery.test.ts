import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { databaseURL, modelRequests, startStack, tokenSource } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

type Fault = "unknownChannel" | "lostBefore" | "lostAfter" | "html" | "cut";

let stack: Stack;
const database = new pg.Pool({ connectionString: databaseURL, max: 2 });

afterAll(async () => {
  await database.end();
});

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

function cutAfterFirstFrame(response: Response): Response {
  const reader = response.body?.getReader();
  let frames = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const read = await reader?.read();
      if (!read || read.done || frames >= 1) {
        await reader?.cancel();
        controller.error(new Error("network dropped"));
        return;
      }
      frames += 1;
      controller.enqueue(read.value);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

/*
 * An outer fetch that applies the scripted fault to each tunnel request in
 * turn: a channel rejection or a lost request that never reaches the
 * service, or, once the service has answered, a lost answer, an HTML page or
 * a stream cut after its first chunk.
 */
function faultyClient(faults: (Fault | undefined)[]): { client: AssistantClient; tunnels: () => number } {
  let tunnels = 0;
  const faulty: typeof fetch = async (input, init) => {
    if (!String(input).includes("/v1/c/")) {
      return fetch(input, init);
    }
    const fault = faults[tunnels];
    tunnels += 1;
    if (fault === "unknownChannel") {
      return new Response(JSON.stringify({ error: "unknown_channel" }), { status: 404, headers: { "content-type": "application/json" } });
    }
    if (fault === "lostBefore") {
      throw new TypeError("network down");
    }
    const response = await fetch(input, init);
    if (fault === "lostAfter") {
      void response.body?.cancel();
      throw new TypeError("network dropped");
    }
    if (fault === "html") {
      void response.body?.cancel();
      return new Response("<html>gateway</html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (fault === "cut") {
      return cutAfterFirstFrame(response);
    }
    return response;
  };
  const client = createAssistantClient({ serviceURL: stack.service.url, assistantID: stack.assistant.assistantID, getSessionToken: tokenSource(stack.service.url, stack.key, stack.assistant.assistantID), fetch: faulty, verification: "off" });
  return { client, tunnels: () => tunnels };
}

async function messagesOf(conversationID: string): Promise<number> {
  const { rows } = await database.query("SELECT 1 FROM conversation_entries JOIN conversations USING (conversation_key) WHERE conversation_id = $1", [conversationID]);
  return rows.length;
}

describe("delivering a Turn through a faulty channel", () => {
  it("resends a rejected Turn once after a read that does not show it, and delivers it once", async () => {
    const { client, tunnels } = faultyClient(["unknownChannel"]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toEqual({ status: "completed", text: "Hello world" });
    expect([tunnels(), modelRequests(stack.fake).length, await messagesOf(conversation.conversationID)]).toEqual([3, 1, 2]);
    client.close();
  });

  it("sends a Turn rejected twice exactly twice and ends it requestRejected", async () => {
    const { client, tunnels } = faultyClient(["unknownChannel", undefined, "unknownChannel"]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "failed", reason: "requestRejected", endedBy: "transport" });
    expect([tunnels(), modelRequests(stack.fake).length, await messagesOf(conversation.conversationID)]).toEqual([3, 0, 0]);
    client.close();
  });

  it("never resends a non-creating Turn whose read after a rejection answers a sealed error", async () => {
    const { client, tunnels } = faultyClient([undefined, "unknownChannel"]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    await database.query(
      "UPDATE conversation_entries SET content = substring(content from 1 for 40) WHERE sequence = 1 AND conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1)",
      [conversation.conversationID],
    );
    expect(await conversation.sendMessage("Again")).toMatchObject({ status: "failed", reason: "requestRejected", endedBy: "transport" });
    expect([tunnels(), modelRequests(stack.fake).length]).toEqual([3, 1]);
    client.close();
  });

  it("never resends after a lost request, returning responseLost when the read does not show it", async () => {
    const { client, tunnels } = faultyClient(["lostBefore"]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "failed", reason: "responseLost", endedBy: "transport" });
    expect([tunnels(), modelRequests(stack.fake).length, await messagesOf(conversation.conversationID)]).toEqual([2, 0, 0]);
    client.close();
  });

  it("carries on from the stored Turn after a lost answer or an HTML page, with one model call each and no second send", async () => {
    for (const fault of ["lostAfter", "html"] as const) {
      stack.fake.set({ frameDelayMs: 20 });
      const { client, tunnels } = faultyClient([fault]);
      const conversation = client.startConversation();
      stack.innerRequests.length = 0;
      expect(await conversation.sendMessage("Hi"), fault).toEqual({ status: "completed", text: "Hello world" });
      const conversationPath = `/v1/assistants/${stack.assistant.assistantID}/conversations/${conversation.conversationID}`;
      expect(stack.innerRequests.filter(({ path }) => path.startsWith(conversationPath)).map(({ method, path }) => `${method} ${path}`), fault).toEqual([
        `POST ${conversationPath}/turns`,
        `GET ${conversationPath}`,
        `GET ${conversationPath}`,
      ]);
      expect([tunnels(), await messagesOf(conversation.conversationID)], fault).toEqual([3, 2]);
      client.close();
    }
    expect(modelRequests(stack.fake)).toHaveLength(2);
  });

  it("shows a Turn whose stream broke mid-run as unfinished, once, then its stored answer, without a second send", async () => {
    stack.fake.set({ frameDelayMs: 150 });
    const { client } = faultyClient(["cut"]);
    const conversation = client.startConversation();
    const events: string[] = [];
    const outcome = await conversation.sendMessage("Hi", { onEvent: (event) => events.push(event.kind) });
    expect(outcome).toEqual({ status: "completed", text: "Hello world" });
    expect(events.filter((kind) => kind === "turn.unfinished")).toHaveLength(1);
    expect([modelRequests(stack.fake).length, await messagesOf(conversation.conversationID)]).toEqual([1, 2]);
    client.close();
  });

  it("recovers the detail and partial text of a Turn that stalled after its stream broke, without a second send", async () => {
    stack.fake.set({ scenario: "stall" });
    const { client } = faultyClient(["cut"]);
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toStrictEqual({ status: "failed", reason: "modelFailed", endedBy: "service", detail: "stalled", partialText: "Hello world" });
    expect([modelRequests(stack.fake).length, await messagesOf(conversation.conversationID)]).toEqual([1, 2]);
    client.close();
  });
});
