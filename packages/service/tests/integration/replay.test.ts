import { randomUUID } from "node:crypto";
import { turnPath } from "@usewisp/embed-protocol/turn";
import { createAssistantClient } from "@usewisp/embed-sdk/client";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { openChannel, postFrame, readReply, sealFrame } from "../helpers/fakeEnclave.js";
import { databaseURL, modelRequests, serviceConfig, startStack, startTestService, tokenSource } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  await stack.close();
});

afterAll(async () => {
  await database.end();
});

async function count(sql: string, value: string): Promise<number> {
  const { rows } = await database.query<{ count: number }>(sql, [value]);
  return rows[0]?.count ?? -1;
}

describe("a recorded frame sent again", () => {
  it("is refused, for every frame of a recorded session, by the same service and by one that restarted, without a row or a model call", async () => {
    const frames: { url: string; body: Uint8Array<ArrayBuffer> }[] = [];
    const recording: typeof fetch = (input, init) => {
      if (init?.body instanceof Uint8Array && String(input).includes("/v1/c/")) {
        frames.push({ url: String(input), body: new Uint8Array(init.body) });
      }
      return fetch(input, init);
    };
    const { assistantID } = stack.assistant;
    const client = createAssistantClient({ serviceURL: stack.service.url, assistantID, getSessionToken: tokenSource(stack.service.url, stack.key, assistantID), fetch: recording, verification: "off" });
    const conversation = client.startConversation();
    expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
    await conversation.addContextualUpdate("On the invoices page");
    client.close();
    expect(frames).toHaveLength(2);
    const state = async () => [
      await count("SELECT count(*)::int AS count FROM conversations WHERE assistant_id = $1", assistantID),
      await count("SELECT count(*)::int AS count FROM conversation_entries e JOIN conversations c USING (conversation_key) WHERE c.assistant_id = $1", assistantID),
      modelRequests(stack.fake).length,
    ];
    const before = await state();
    const replay = async (base: string) => {
      const answers: unknown[] = [];
      for (const frame of frames) {
        const answer = await fetch(`${base}${new URL(frame.url).pathname}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: frame.body });
        answers.push([answer.status, await answer.json()]);
      }
      return answers;
    };
    expect(await replay(stack.service.url)).toEqual(frames.map(() => [409, { error: "counter_replayed" }]));
    const restarted = await startTestService(serviceConfig(stack.fake));
    try {
      expect(await replay(restarted.url)).toEqual(frames.map(() => [404, { error: "unknown_channel" }]));
    } finally {
      await restarted.close();
    }
    expect(await state()).toEqual(before);
  });

  it("runs once when two copies arrive together", async () => {
    const { assistantID } = stack.assistant;
    const conversations = () => count("SELECT count(*)::int AS count FROM conversations WHERE assistant_id = $1", assistantID);
    const before = await conversations();
    const channel = await openChannel(stack.service.url);
    const head = { method: "POST", path: turnPath(assistantID, randomUUID()), headers: { authorization: `Bearer ${await stack.token()}`, "content-type": "application/json", accept: "text/event-stream" } };
    const frame = await sealFrame(channel, 1, head, new TextEncoder().encode(JSON.stringify({ messageID: randomUUID(), message: { text: "Hi" }, createsConversation: true })));
    const answers = await Promise.all([postFrame(channel, frame), postFrame(channel, frame)]);
    const executed = answers.filter((answer) => answer.status === 200);
    const refused = answers.filter((answer) => answer.status === 409);
    expect([executed.length, refused.length]).toEqual([1, 1]);
    expect(await refused[0]?.json()).toEqual({ error: "counter_replayed" });
    expect((await readReply(channel, 1, executed[0] ?? new Response())).head.status).toBe(200);
    expect(await conversations()).toBe(before + 1);
  });
});
