import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPool } from "../../src/database.js";
import type { LogRecord } from "../../src/log.js";
import { startRetentionSweeps, sweepPoolOptions, sweepRetention, sweepRoute } from "../../src/retentionSweep.js";
import type { SweepOutcome } from "../../src/retentionSweep.js";
import { createKeyring } from "../../src/rootKey.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { age, exists, forget, idleRows, startRetentionStack, storedConversation, unreadableAssistant } from "../helpers/retention.js";
import type { RetainedAssistant, RetentionStack } from "../helpers/retention.js";
import { rootKey, waitFor } from "../helpers/stack.js";
import { queriesThrough } from "../helpers/storage.js";

const keyring = createKeyring(rootKey);
const ignoreReports = () => undefined;
const fresh = isolatedDatabase("wisp_embed_retention_sweep");
let database: pg.Pool;
let stack: RetentionStack;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 4 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

beforeEach(async () => {
  stack = await startRetentionStack(fresh.url, 3_600_000);
});

afterEach(() => stack.close());

describe("the retention sweep", () => {
  it("deletes in batches of 500 on the database clock, from two instances at once, and skips rows another sweep holds", async () => {
    const { assistantID, organizationID, client } = await stack.assistant(15);
    const recent = await storedConversation(client);
    const remaining = async () => (await database.query<{ conversationID: string }>('SELECT conversation_id AS "conversationID" FROM conversations WHERE assistant_id = $1', [assistantID])).rows.map((row) => row.conversationID);
    const deletes: string[] = [];
    const counting = queriesThrough(database, (text) => {
      if (text.includes("DELETE FROM conversations WHERE conversation_key IN")) {
        deletes.push(text);
      }
    });
    await idleRows(database, organizationID, assistantID, 1_200);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 365 * 24 * 60 * 60 * 1000 });
    try {
      await sweepRetention(counting, keyring, ignoreReports);
    } finally {
      vi.useRealTimers();
    }
    expect([deletes.length, await remaining()]).toEqual([3, [recent.conversationID]]);
    await idleRows(database, organizationID, assistantID, 1_000);
    const instances = [createPool(fresh.url, sweepPoolOptions), createPool(fresh.url, sweepPoolOptions)];
    await Promise.all(instances.map((instance) => sweepRetention(instance, keyring, ignoreReports)));
    await Promise.all(instances.map((instance) => instance.end()));
    expect(await remaining()).toEqual([recent.conversationID]);
    await idleRows(database, organizationID, assistantID, 10);
    const holder = await database.connect();
    try {
      await holder.query("BEGIN");
      const held = (await holder.query<{ conversationID: string }>('SELECT conversation_id AS "conversationID" FROM conversations WHERE assistant_id = $1 AND conversation_id <> $2 LIMIT 4 FOR UPDATE', [assistantID, recent.conversationID])).rows.map((row) => row.conversationID);
      const started = Date.now();
      await sweepRetention(database, keyring, ignoreReports);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect((await remaining()).sort()).toEqual([recent.conversationID, ...held].sort());
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await sweepRetention(database, keyring, ignoreReports);
    expect(await remaining()).toEqual([recent.conversationID]);
  });

  it("keeps a Conversation created long ago whose last message is recent", async () => {
    const { client } = await stack.assistant(15);
    const conversation = await storedConversation(client);
    await database.query("UPDATE conversations SET created_at = now() - interval '1 day', last_message_at = now() WHERE conversation_id = $1", [conversation.conversationID]);
    await sweepRetention(database, keyring, ignoreReports);
    expect(await exists(database, conversation.conversationID)).toBe(true);
  });

  it("halves a batch cancelled for the statement timeout until it goes through", async () => {
    const { assistantID, organizationID } = await stack.assistant(15);
    await idleRows(database, organizationID, assistantID, 300);
    const limits: unknown[] = [];
    let heavy = 2;
    const halving = queriesThrough(database, (text, values) => {
      if (text.includes("DELETE FROM conversations WHERE conversation_key IN")) {
        limits.push(values[2]);
        if (heavy > 0) {
          heavy -= 1;
          throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
        }
      }
    });
    await sweepRetention(halving, keyring, ignoreReports);
    expect([limits, (await database.query("SELECT 1 FROM conversations WHERE assistant_id = $1", [assistantID])).rows.length]).toEqual([[500, 250, 125, 125, 125], 0]);
  });

  it("lets PostgreSQL cancel a Conversation whose cascade waits past the timeout, deletes the older ones, sweeps the next Assistant, and deletes it once free", async () => {
    const stuck = await stack.assistant(15);
    const next = await stack.assistant(15);
    const idleConversation = async (owner: RetainedAssistant, minutes: number) => {
      const conversation = owner.client.startConversation();
      expect(await conversation.sendMessage("Hi")).toMatchObject({ status: "completed" });
      await age(database, conversation.conversationID, minutes);
      return conversation.conversationID;
    };
    const held = await idleConversation(stuck, 16);
    const freed = await idleConversation(stuck, 30);
    const other = await idleConversation(next, 20);
    const shortTimeout = createPool(fresh.url, { ...sweepPoolOptions, statementTimeoutMs: 300 });
    const stuckFirst = queriesThrough(shortTimeout, () => undefined, (result) => ({ ...result, rows: [...result.rows].sort((a, b) => Number(b.assistant_id === stuck.assistantID) - Number(a.assistant_id === stuck.assistantID)) }));
    const holder = await database.connect();
    const reported: SweepOutcome[] = [];
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM conversation_entries WHERE conversation_key = (SELECT conversation_key FROM conversations WHERE conversation_id = $1) FOR UPDATE", [held]);
      await sweepRetention(stuckFirst, keyring, (outcome) => reported.push(outcome));
      expect([reported, await exists(database, held), await exists(database, freed), await exists(database, other)]).toEqual([["internalError"], true, false, false]);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    await sweepRetention(shortTimeout, keyring, (outcome) => reported.push(outcome));
    await shortTimeout.end();
    expect([reported, await exists(database, held)]).toEqual([["internalError"], false]);
  });

  it("logs a failure or an unreadable Assistant without content, keeps that Assistant's Conversations, and tries again at the next sweep", async () => {
    const { organizationID, client } = await stack.assistant(15);
    const conversation = await storedConversation(client);
    await age(database, conversation.conversationID, 20);
    const unreadable = await unreadableAssistant(stack.service.url, database);
    let failures = 1;
    const flaky = queriesThrough(database, () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error(`database down ${organizationID}`);
      }
    });
    const sweepLogs: LogRecord[] = [];
    const sweeps = startRetentionSweeps(flaky, keyring, 50, (record) => sweepLogs.push(record));
    try {
      await waitFor(async () => !(await exists(database, conversation.conversationID)));
    } finally {
      await sweeps.stop();
    }
    expect(sweepLogs[0]).toEqual({ route: sweepRoute, status: 500, durationMs: expect.any(Number), outcome: "internalError" });
    expect(sweepLogs.slice(1).map((record) => record.outcome)).toContain("storedDataIntegrity");
    expect(sweepLogs.slice(1).every((record) => record.outcome === "storedDataIntegrity")).toBe(true);
    expect(JSON.stringify(sweepLogs)).not.toContain(organizationID);
    expect((await database.query("SELECT 1 FROM conversations WHERE assistant_id = $1", [unreadable])).rows).toHaveLength(1);
    await forget(database, unreadable);
  });

  it("reports an Assistant whose document read fails and sweeps the next one", async () => {
    const owners = [await stack.assistant(15), await stack.assistant(15)];
    const conversations = await Promise.all(owners.map((owner) => storedConversation(owner.client)));
    await Promise.all(conversations.map((conversation) => age(database, conversation.conversationID, 20)));
    let failures = 1;
    const failingRead = queriesThrough(database, (text) => {
      if (text.includes("FROM assistants WHERE assistant_id = $1") && failures > 0) {
        failures -= 1;
        throw new Error("database down");
      }
    });
    const reported: SweepOutcome[] = [];
    await sweepRetention(failingRead, keyring, (outcome) => reported.push(outcome));
    const kept = await Promise.all(conversations.map((conversation) => exists(database, conversation.conversationID)));
    expect([reported, kept.filter(Boolean).length]).toEqual([["internalError"], 1]);
  });

  it("logs an unreadable Assistant and a failed one in the same sweep, once each", async () => {
    const { client } = await stack.assistant(15);
    const conversation = await storedConversation(client);
    await age(database, conversation.conversationID, 20);
    const unreadable = await unreadableAssistant(stack.service.url, database);
    const failingDeletes = queriesThrough(database, (text) => {
      if (text.includes("DELETE FROM conversations WHERE conversation_key IN")) {
        throw new Error("database down");
      }
    });
    const logged: LogRecord[] = [];
    await startRetentionSweeps(failingDeletes, keyring, 3_600_000, (record) => logged.push(record)).stop();
    expect(logged.map((record) => record.outcome).sort()).toEqual(["internalError", "storedDataIntegrity"]);
    expect(await exists(database, conversation.conversationID)).toBe(true);
    await forget(database, unreadable);
  });

});
