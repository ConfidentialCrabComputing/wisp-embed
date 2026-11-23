import { turnPath } from "@wisp-embed/protocol/turn";
import { createAssistantClient } from "@wisp-embed/sdk/client";
import type { AssistantClient } from "@wisp-embed/sdk/client";
import type { Conversation } from "@wisp-embed/sdk/conversation";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { acceptTurn } from "../../src/turnStore.js";
import { conversationScope } from "../../src/entryCodec.js";
import { createKeyring } from "../../src/rootKey.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { databaseURL, endUserID, modelRequests, postTurn, rootKey, startStack, tokenSource, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";
import { transcript } from "../helpers/tools.js";
import type { ChatRequest } from "../helpers/tools.js";

const database = new pg.Pool({ connectionString: databaseURL, max: 2 });
let stack: Stack;
const tabs: AssistantClient[] = [];

beforeEach(async () => {
  stack = await startStack();
});

afterEach(async () => {
  for (const tab of tabs.splice(0)) {
    tab.close();
  }
  await stack.close();
});

function anotherTab(): Conversation {
  const tab = createAssistantClient({ verification: "off", serviceURL: stack.service.url, assistantID: stack.assistant.assistantID, getSessionToken: tokenSource(stack.service.url, stack.key, stack.assistant.assistantID) });
  tabs.push(tab);
  return tab.openConversation(stack.conversation.conversationID);
}

afterAll(async () => {
  await database.end();
});

async function entryKinds(conversationID: string): Promise<string[]> {
  const record = await stack.client.openConversation(conversationID).read();
  return record.entries.map((entry) => entry.kind);
}

async function untilModelCalled(): Promise<void> {
  await waitFor(() => modelRequests(stack.fake).length > 0);
}

function cuttingFetch(): { fetch: typeof fetch; arm: () => void } {
  let armed = false;
  return {
    arm: () => {
      armed = true;
    },
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      if (!armed || !String(input).includes("/v1/c/") || !response.body) {
        return response;
      }
      armed = false;
      const reader = response.body.getReader();
      let seen = "";
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (/data: [^\n]*\n\n/.test(seen)) {
            await reader.cancel();
            controller.error(new Error("network dropped"));
            return;
          }
          const { value, done } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          seen += new TextDecoder().decode(value);
          controller.enqueue(value);
        },
      });
      return new Response(body, { status: response.status, headers: response.headers });
    },
  };
}

describe("one Turn at a time", () => {
  it("refuses a second concurrent Turn on the same Conversation from another page", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const first = stack.conversation.sendMessage("first");
    await untilModelCalled();
    expect(await anotherTab().sendMessage("second")).toEqual({ status: "failed", reason: "refused", httpStatus: 409, code: "turnInProgress" });
    expect(await first).toMatchObject({ status: "completed" });
    expect(await entryKinds(stack.conversation.conversationID)).toEqual(["endUserMessage", "assistantMessage"]);
  });

  it("lets exactly one of five simultaneous Turns in", async () => {
    expect(await stack.conversation.sendMessage("opening")).toMatchObject({ status: "completed" });
    stack.fake.set({ frameDelayMs: 30 });
    const outcomes = await Promise.all(Array.from({ length: 5 }, (_unused, index) => anotherTab().sendMessage(`attempt ${index}`)));
    expect(outcomes.filter((outcome) => outcome.status === "completed")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "failed" && outcome.httpStatus === 409)).toHaveLength(4);
    expect(await entryKinds(stack.conversation.conversationID)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
    expect(modelRequests(stack.fake)).toHaveLength(2);
  });

  it("sends a message written on the same page while the previous one is answered once that answer is stored", async () => {
    stack.fake.set({ frameDelayMs: 30 });
    const first = stack.conversation.sendMessage("first");
    await untilModelCalled();
    const second = stack.conversation.sendMessage("second");
    expect(await Promise.all([first, second])).toEqual([
      { status: "completed", text: "Hello world" },
      { status: "completed", text: "Hello world" },
    ]);
    expect(await entryKinds(stack.conversation.conversationID)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
    const [, later] = modelRequests(stack.fake);
    expect(transcript(JSON.parse(later?.body ?? "{}") as ChatRequest).map((message) => message.content).slice(-3)).toEqual(["first", "Hello world", "second"]);
  });

  it("lets a waiting message go when its caller aborts, and keeps later messages waiting for the earlier ones", async () => {
    stack.fake.set({ frameDelayMs: 30 });
    const first = stack.conversation.sendMessage("first");
    await untilModelCalled();
    const controller = new AbortController();
    const abandoned = stack.conversation.sendMessage("abandoned", { signal: controller.signal });
    const third = stack.conversation.sendMessage("third");
    controller.abort();
    expect(await abandoned).toEqual({ status: "failed", reason: "aborted" });
    expect(await first).toMatchObject({ status: "completed" });
    expect(await third).toMatchObject({ status: "completed" });
    expect(await entryKinds(stack.conversation.conversationID)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "assistantMessage"]);
  });

  it("recovers a lease left by a crashed request once it expires, and not before", async () => {
    const conversationID = stack.conversation.conversationID;
    const scope = conversationScope(createKeyring(rootKey), { organizationID: stack.organization.organizationID, assistantID: stack.assistant.assistantID, endUserID });
    await acceptTurn(database, scope, conversationID, { kind: "message", text: "lost in a crash", images: [], provisionalTitle: "lost in a crash", contextualUpdates: [], createsConversation: true }, {
      limits: { tokensPerEndUserPerDay: 100_000, concurrentTurnsPerEndUser: 2 },
      leaseSeconds: 60,
      readsImages: true,
      prepare: () => ({ assembled: undefined, holdTokens: 0 }),
    });
    expect(await stack.conversation.sendMessage("blocked")).toEqual({ status: "failed", reason: "refused", httpStatus: 409, code: "turnInProgress" });
    await database.query("UPDATE conversations SET turn_expires_at = now() - interval '1 second' WHERE conversation_id = $1", [conversationID]);
    expect(await stack.conversation.sendMessage("after the crash")).toMatchObject({ status: "completed" });
    expect(await entryKinds(conversationID)).toEqual(["endUserMessage", "turnFailed", "endUserMessage", "assistantMessage"]);
  });
});

describe("bounds of a Turn", () => {
  it("holds the lease for TURN_TIMEOUT_MS plus 30 seconds", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const pending = stack.conversation.sendMessage("Hi");
    await untilModelCalled();
    const { rows } = await database.query<{ seconds: number }>("SELECT extract(epoch FROM turn_expires_at - now())::float AS seconds FROM conversations WHERE conversation_id = $1", [
      stack.conversation.conversationID,
    ]);
    expect(rows[0]?.seconds).toBeGreaterThan(48);
    expect(rows[0]?.seconds).toBeLessThanOrEqual(50);
    await pending;
  });

  it("fails a model call that outlasts TURN_TIMEOUT_MS, an answer over 1 MB, and one cut short by its length", async () => {
    const short = await startStack({ turnTimeoutMs: 150 });
    try {
      short.fake.set({ frameDelayMs: 100 });
      expect(await short.conversation.sendMessage("Hi")).toEqual({ status: "failed", reason: "modelFailed" });
    } finally {
      await short.close();
    }
    stack.fake.set({ deltas: ["é".repeat(300_000), "é".repeat(300_000)] });
    expect(await stack.conversation.sendMessage("Long")).toEqual({ status: "failed", reason: "modelFailed" });
    stack.fake.set({ scenario: "lengthLimited", deltas: ["Half an"] });
    expect(await stack.conversation.sendMessage("Cut")).toEqual({ status: "failed", reason: "modelFailed" });
    expect(await entryKinds(stack.conversation.conversationID)).toEqual(["endUserMessage", "turnFailed", "endUserMessage", "turnFailed"]);
  });
});

describe("the stored outcome", () => {
  it("is committed before its terminal event reaches the browser, completed or failed, even when the commit is slow", async () => {
    const fresh = isolatedDatabase("wisp_embed_ordering");
    await fresh.create();
    const slow = await startStack({ databaseURL: fresh.url });
    const direct = new pg.Pool({ connectionString: fresh.url, max: 1 });
    try {
      await direct.query("CREATE FUNCTION slow_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.5); RETURN NULL; END $$");
      await direct.query(
        "CREATE CONSTRAINT TRIGGER slow_commit AFTER INSERT ON conversation_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.sequence % 2 = 0) EXECUTE FUNCTION slow_commit()",
      );
      const storedWhenSeen = async (terminal: string): Promise<number> => {
        const response = await postTurn(slow.service.url, turnPath(slow.assistant.assistantID, slow.conversation.conversationID), JSON.stringify({ message: { text: "Hi" }, createsConversation: true }), await slow.token());
        const reader = response.body?.getReader();
        let received = "";
        while (reader && !received.includes(terminal)) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          received += new TextDecoder().decode(chunk.value);
        }
        const { rowCount } = await direct.query("SELECT 1 FROM conversation_entries");
        await reader?.cancel();
        expect(received).toContain(terminal);
        return rowCount ?? 0;
      };
      expect(await storedWhenSeen("turn.completed")).toBe(2);
      slow.fake.set({ scenario: "unavailable" });
      expect(await storedWhenSeen("turn.failed")).toBe(4);
      expect((await slow.conversation.read()).entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "assistantMessage", "endUserMessage", "turnFailed"]);
    } finally {
      await direct.end();
      await slow.close();
      await fresh.drop();
    }
  });

  it("is recovered by the SDK after a mid-stream disconnect, from one model call", async () => {
    stack.fake.set({ deltas: ["one", " two", " three"], frameDelayMs: 40 });
    const cutting = cuttingFetch();
    const client = createAssistantClient({
      serviceURL: stack.service.url,
      assistantID: stack.assistant.assistantID,
      getSessionToken: tokenSource(stack.service.url, stack.key, stack.assistant.assistantID),
      fetch: cutting.fetch,
      verification: "off",
    });
    const conversation = client.startConversation();
    const events: string[] = [];
    cutting.arm();
    expect(await conversation.sendMessage("Hi", { onEvent: (event) => events.push(event.kind) })).toEqual({ status: "completed", text: "one two three" });
    expect([events[0], events.includes("turn.completed")]).toEqual(["turn.started", false]);
    expect(modelRequests(stack.fake)).toHaveLength(1);
    client.close();
  });

  it("is never written once the Conversation was deleted during its Turn, whose stream ends conversationDeleted", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const pending = stack.conversation.sendMessage("Hi");
    await untilModelCalled();
    const { rows } = await database.query<{ conversation_key: string }>("SELECT conversation_key FROM conversations WHERE conversation_id = $1", [stack.conversation.conversationID]);
    expect((await database.query("SELECT 1 FROM conversation_entries WHERE conversation_key = $1", [rows[0]?.conversation_key])).rowCount).toBe(1);
    await stack.client.deleteConversation(stack.conversation.conversationID);
    expect(await pending).toEqual({ status: "failed", reason: "conversationDeleted" });
    const { rowCount } = await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [stack.conversation.conversationID]);
    expect(rowCount).toBe(0);
    expect((await database.query("SELECT 1 FROM conversation_entries WHERE conversation_key = $1", [rows[0]?.conversation_key])).rowCount).toBe(0);
  });

  it("records a Turn whose expired lease another Turn took over as expired, once, and leaves the new Turn alone", async () => {
    stack.fake.set({ frameDelayMs: 60 });
    const slow = stack.conversation.sendMessage("slow");
    await untilModelCalled();
    await database.query("UPDATE conversations SET turn_expires_at = now() - interval '1 second' WHERE conversation_id = $1", [stack.conversation.conversationID]);
    const takeover = anotherTab().sendMessage("takeover");
    expect(await slow).toEqual({ status: "failed", reason: "turnExpired" });
    expect(await takeover).toMatchObject({ status: "completed" });
    const { entries } = await stack.conversation.read();
    expect(entries.map((entry) => entry.kind)).toEqual(["endUserMessage", "turnFailed", "endUserMessage", "assistantMessage"]);
    expect([entries[1]?.turnID, entries[3]?.turnID]).toEqual([entries[0]?.turnID, entries[2]?.turnID]);
  });
});
