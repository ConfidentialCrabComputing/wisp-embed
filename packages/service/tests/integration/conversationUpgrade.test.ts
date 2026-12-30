import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifierOf, verifierPurpose } from "../../src/apiKeys.js";
import { migrate } from "../../src/migrate.js";
import { deriveKey } from "../../src/rootKey.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { mintSessionToken, serviceFetch } from "../helpers/sealed.js";
import { serviceConfig, startTestService } from "../helpers/stack.js";
import {
  vectorAPIKeyID,
  vectorAssistantID,
  vectorConversationID,
  vectorEndUserHash,
  vectorEndUserID,
  vectorOrganizationID,
  vectorRoot,
  vectorSealedAPIKeyName,
  vectorSealedAssistant,
  vectorSealedEntry,
  vectorSealedOrganizationName,
  vectorSealedTitle,
  vectorSequence,
  vectorTurnID,
} from "../helpers/vectors.js";

const fresh = isolatedDatabase("wisp_embed_upgrade");
const migrations = fileURLToPath(new URL("../../migrations", import.meta.url));
const hex = (value: string) => Buffer.from(value, "hex");
const secret = "B".repeat(43);
let database: pg.Pool;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 1 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

async function migrateBetween(from: string, to: string): Promise<void> {
  await database.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const name of readdirSync(migrations).filter((file) => file.endsWith(".sql") && file >= from && file < to).sort()) {
    await database.query(readFileSync(`${migrations}/${name}`, "utf8"));
    await database.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
  }
}

async function populate(): Promise<void> {
  const verifier = verifierOf(deriveKey(vectorRoot, verifierPurpose), { keyID: vectorAPIKeyID, organizationID: vectorOrganizationID, assistantIDs: null }, secret);
  await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, $2, 1000)", [vectorOrganizationID, hex(vectorSealedOrganizationName)]);
  await database.query("INSERT INTO api_keys (key_id, organization_id, name, verifier) VALUES ($1, $2, $3, $4)", [vectorAPIKeyID, vectorOrganizationID, hex(vectorSealedAPIKeyName), verifier]);
  await database.query("INSERT INTO assistants (assistant_id, organization_id, document) VALUES ($1, $2, $3)", [vectorAssistantID, vectorOrganizationID, hex(vectorSealedAssistant)]);
  await database.query(
    `INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title, history_start, created_at, last_message_at, turn_id, turn_expires_at)
     VALUES ($1, $2, $3, $4, $5, '\\x01ff', now() - interval '2 days', now() - interval '1 minute', $6, now() - interval '30 seconds')`,
    [vectorConversationID, vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash), hex(vectorSealedTitle), vectorTurnID],
  );
  await database.query("INSERT INTO conversation_entries (conversation_id, sequence, organization_id, content) VALUES ($1, $2, $3, $4)", [vectorConversationID, vectorSequence, vectorOrganizationID, hex(vectorSealedEntry)]);
  await database.query("INSERT INTO contextual_updates (conversation_id, sequence, organization_id, content) VALUES ($1, 1, $2, '\\x0102')", [vectorConversationID, vectorOrganizationID]);
  await database.query("INSERT INTO conversation_images (conversation_id, sequence, position, organization_id, content) VALUES ($1, $2, 0, $3, '\\x0304')", [vectorConversationID, vectorSequence, vectorOrganizationID]);
}

async function rows(join: string, lease = ", turn_id, turn_expires_at"): Promise<unknown[]> {
  const read = async (sql: string) => (await database.query(sql)).rows;
  return [
    await read(`SELECT conversation_id, organization_id, assistant_id, end_user_hash, title, history_start, created_at, last_message_at${lease} FROM conversations`),
    await read(`SELECT c.conversation_id, x.sequence, x.organization_id, x.content, x.created_at FROM conversation_entries x JOIN conversations c ON ${join}`),
    await read(`SELECT c.conversation_id, x.sequence, x.organization_id, x.content, x.created_at FROM contextual_updates x JOIN conversations c ON ${join}`),
    await read(`SELECT c.conversation_id, x.sequence, x.position, x.organization_id, x.content FROM conversation_images x JOIN conversations c ON ${join}`),
  ];
}

describe("upgrading a populated database to scoped Conversation ids", () => {
  it("keeps every row, its ownership, times, lease and ciphertext, which still opens, and cascades deletions through the new key", async () => {
    await migrateBetween("0", "012");
    await populate();
    const before = await rows("c.conversation_id = x.conversation_id AND c.organization_id = x.organization_id");
    await migrateBetween("012", "013");
    expect(await rows("c.conversation_key = x.conversation_key")).toEqual(before);
    const kept = await rows("c.conversation_key = x.conversation_key", "");
    expect(await migrate(fresh.url)).toEqual(readdirSync(migrations).filter((file) => file.endsWith(".sql") && file >= "013").sort());
    expect(await rows("c.conversation_key = x.conversation_key", "")).toEqual(kept);
    const fake = await startFakeProxy();
    const service = await startTestService(serviceConfig(fake, { databaseURL: fresh.url, rootKey: vectorRoot }), () => undefined);
    try {
      const { token } = await mintSessionToken({ serviceURL: service.url, apiKey: `wek_${vectorAPIKeyID}_${secret}`, assistantID: vectorAssistantID, endUserID: vectorEndUserID });
      const read = await serviceFetch(`${service.url}/v1/assistants/${vectorAssistantID}/conversations/${vectorConversationID}`, { headers: { authorization: `Bearer ${token}` } });
      const record = (await read.json()) as { title: string; entries: { text: string }[] };
      expect([read.status, record.title, record.entries.map((entry) => entry.text)]).toEqual([200, "Payment links", ["Hi"]]);
    } finally {
      await service.close();
      await fake.close();
    }
    const count = async (table: string) => (await database.query<{ count: number }>(`SELECT count(*)::int AS count FROM ${table}`)).rows[0]?.count;
    await database.query("DELETE FROM conversation_entries WHERE sequence = $1", [vectorSequence]);
    expect([await count("conversation_images"), await count("contextual_updates")]).toEqual([0, 1]);
    await database.query("DELETE FROM conversations");
    expect([await count("conversation_entries"), await count("contextual_updates")]).toEqual([0, 0]);
  });

  it("refuses a second row with the same scoped id, and child rows whose Organization differs from their Conversation's", async () => {
    await database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, '\\x00')", [vectorConversationID, vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash)]);
    await expect(database.query("INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, '\\x00')", [vectorConversationID, vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash)])).rejects.toMatchObject({ code: "23505" });
    const other = "00000000-0000-4000-8000-0000000000aa";
    await database.query("INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES ($1, '\\x00', 1)", [other]);
    await expect(database.query("INSERT INTO conversation_entries (conversation_key, sequence, organization_id, content) SELECT conversation_key, 1, $1, '\\x00' FROM conversations", [other])).rejects.toMatchObject({ code: "23503" });
  });
});

describe("the holder columns of migration 026", () => {
  it("give a row written without a Browser Key, by this or the previous version, its End User as holder, and keep one ID per End User across keys", async () => {
    const conversationID = "00000000-0000-4000-8000-0000000000c1";
    const insert = "INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, browser_key_digest, title) VALUES ($1, $2, $3, $4, $5, '\\x00')";
    const old = "INSERT INTO conversations (conversation_id, organization_id, assistant_id, end_user_hash, title) VALUES ($1, $2, $3, $4, '\\x00') RETURNING holder_hash, browser_key_digest";
    const { rows: written } = await database.query<{ holder_hash: Buffer; browser_key_digest: Buffer | null }>(old, [conversationID, vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash)]);
    expect(written).toEqual([{ holder_hash: hex(vectorEndUserHash), browser_key_digest: null }]);
    await expect(database.query(insert, [conversationID, vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash), Buffer.alloc(32, 5)])).rejects.toMatchObject({ code: "23505" });
    await expect(database.query(insert, ["00000000-0000-4000-8000-0000000000c2", vectorOrganizationID, vectorAssistantID, hex(vectorEndUserHash), Buffer.alloc(31, 5)])).rejects.toMatchObject({ code: "23514" });
  });
});

