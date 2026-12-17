import { createAssistantClient } from "@usewisp/embed-sdk/client";
import type { AssistantClient } from "@usewisp/embed-sdk/client";
import type { Conversation } from "@usewisp/embed-sdk/conversation";
import type pg from "pg";
import type { ServiceLogRecord } from "../../src/log.js";
import type { RunningService } from "../../src/service.js";
import { createTestAssistant, createTestOrganization, testDocument, newClerkOrganizationID } from "./api.js";
import { startFakeProxy } from "./fakeProxy.js";
import type { FakeProxy } from "./fakeProxy.js";
import { mintSessionToken } from "./sealed.js";
import { serviceConfig, startTestService, waitFor } from "./stack.js";

export interface RetainedAssistant {
  key: string;
  assistantID: string;
  organizationID: string;
  client: AssistantClient;
}

export interface RetentionStack {
  fake: FakeProxy;
  service: RunningService;
  logs: ServiceLogRecord[];
  assistant: (retentionMinutes: number, extra?: Record<string, unknown>) => Promise<RetainedAssistant>;
  close: () => Promise<void>;
}

export async function startRetentionStack(databaseURL: string, retentionSweepMs: number): Promise<RetentionStack> {
  const fake = await startFakeProxy();
  const logs: ServiceLogRecord[] = [];
  const service = await startTestService(serviceConfig(fake, { databaseURL, retentionSweepMs }), (record) => logs.push(record));
  const clients: AssistantClient[] = [];
  const assistant = async (retentionMinutes: number, extra: Record<string, unknown> = {}): Promise<RetainedAssistant> => {
    const organization = await createTestOrganization(service.url, "Example", newClerkOrganizationID());
    const key = organization.apiKey.key;
    const { assistantID } = await createTestAssistant(service.url, key, testDocument({ retentionMinutes, ...extra }));
    const getSessionToken = () => mintSessionToken({ serviceURL: service.url, apiKey: key, assistantID, endUserID: "retained", promptVariables: { plan: "pro" } });
    const client = createAssistantClient({ serviceURL: service.url, assistantID, getSessionToken, verification: "off" });
    clients.push(client);
    return { key, assistantID, organizationID: organization.organizationID, client };
  };
  return {
    fake,
    service,
    logs,
    assistant,
    close: async () => {
      for (const client of clients) {
        client.close();
      }
      await service.close();
      await fake.close();
    },
  };
}

export async function age(database: pg.Pool, conversationID: string, minutes: number): Promise<void> {
  await database.query(`UPDATE conversations SET created_at = now() - make_interval(mins => $2), last_message_at = now() - make_interval(mins => $2) WHERE conversation_id = $1`, [conversationID, minutes]);
}

export async function exists(database: pg.Pool, conversationID: string): Promise<boolean> {
  return (await database.query("SELECT 1 FROM conversations WHERE conversation_id = $1", [conversationID])).rows.length > 0;
}

export async function keyOf(database: pg.Pool, conversationID: string): Promise<string> {
  return (await database.query<{ conversation_key: string }>("SELECT conversation_key FROM conversations WHERE conversation_id = $1", [conversationID])).rows[0]?.conversation_key ?? "";
}

export async function holds(database: pg.Pool, table: string, conversationKey: string): Promise<boolean> {
  return (await database.query(`SELECT 1 FROM ${table} WHERE conversation_key = $1`, [conversationKey])).rows.length > 0;
}

export async function idleRows(database: pg.Pool, organizationID: string, assistantID: string, count: number): Promise<void> {
  await database.query(
    `INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title, created_at)
     SELECT gen_random_uuid(), $1, $2, $3, '\\x00', now() - interval '1 hour' FROM generate_series(1, $4::int)`,
    [organizationID, assistantID, Buffer.alloc(32, 9), count],
  );
}

export async function unreadableAssistant(serviceURL: string, database: pg.Pool): Promise<string> {
  const organization = await createTestOrganization(serviceURL, "Example", newClerkOrganizationID());
  const { assistantID } = await createTestAssistant(serviceURL, organization.apiKey.key);
  await database.query("UPDATE assistants SET document = $2 WHERE assistant_id = $1", [assistantID, Buffer.from([1, 2, 3])]);
  await idleRows(database, organization.organizationID, assistantID, 1);
  return assistantID;
}

export async function forget(database: pg.Pool, assistantID: string): Promise<void> {
  await database.query("DELETE FROM conversations WHERE assistant_id = $1", [assistantID]);
}

export async function storedConversation(client: AssistantClient): Promise<Conversation> {
  const conversation = client.startConversation();
  await conversation.sendMessage("Hi");
  await waitFor(async () => (await conversation.read()).title !== "Hi");
  return conversation;
}
