import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, migrationLockID } from "../../src/migrate.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";

const fresh = isolatedDatabase("wisp_embed_schema");
let database: pg.Pool;

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 4 });
});

afterAll(async () => {
  await database.end();
  await fresh.drop();
});

describe("the database schema", () => {
  it("applies each migration exactly once when instances migrate concurrently", async () => {
    const freshDatabase = fresh.url;
    const applied = await Promise.all([
      migrate(freshDatabase),
      migrate(freshDatabase),
      migrate(freshDatabase),
    ]);
    const migrations = readdirSync(
      new URL("../../migrations", import.meta.url),
    ).sort();
    expect(applied.flat().sort()).toEqual(migrations);
    expect(await migrate(freshDatabase)).toEqual([]);
  });

  it("waits for another instance's migration lock longer than the pool's query timeout", async () => {
    const holder = await database.connect();
    await holder.query("SELECT pg_advisory_lock($1)", [migrationLockID]);
    let settled = false;
    const waiting = migrate(fresh.url).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    expect(settled).toBe(false);
    await holder.query("SELECT pg_advisory_unlock($1)", [migrationLockID]);
    holder.release();
    await expect(waiting).resolves.toEqual([]);
  });

  it("keys Conversations by an internal key, unique per Organization, Assistant, End User and public id, and their children through it", async () => {
    await migrate(fresh.url);
    const { rows } = await database.query<{
      table: string;
      definition: string;
    }>(
      `SELECT conrelid::regclass::text AS table, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid::regclass::text IN ('conversations', 'conversation_entries', 'contextual_updates', 'conversation_images') AND contype IN ('p', 'u', 'f')
          AND pg_get_constraintdef(oid) LIKE '%conversation_%' ORDER BY 1, 2`,
    );
    expect(rows.map((row) => `${row.table}: ${row.definition}`)).toEqual([
      "contextual_updates: FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations(conversation_key, organization_id) ON DELETE CASCADE",
      "contextual_updates: PRIMARY KEY (conversation_key, sequence)",
      "conversation_entries: FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations(conversation_key, organization_id) ON DELETE CASCADE",
      "conversation_entries: PRIMARY KEY (conversation_key, sequence)",
      "conversation_images: FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations(conversation_key, organization_id) ON DELETE CASCADE",
      "conversation_images: FOREIGN KEY (conversation_key, sequence) REFERENCES conversation_entries(conversation_key, sequence) ON DELETE CASCADE",
      'conversation_images: PRIMARY KEY (conversation_key, sequence, "position")',
      "conversations: PRIMARY KEY (conversation_key)",
      "conversations: UNIQUE (conversation_key, organization_id)",
      "conversations: UNIQUE (organization_id, assistant_id, end_user_hash, conversation_id)",
    ]);
  });

  it("puts a non-null Organization ID on every domain table", async () => {
    await migrate(fresh.url);
    const { rows } = await database.query<{
      table_name: string;
      is_nullable: string | null;
      data_type: string | null;
    }>(
      `SELECT t.table_name, c.is_nullable, c.data_type
         FROM information_schema.tables t
         LEFT JOIN information_schema.columns c
           ON c.table_schema = t.table_schema AND c.table_name = t.table_name AND c.column_name = 'organization_id'
        WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND t.table_name <> 'schema_migrations'
        ORDER BY t.table_name`,
    );
    expect(rows.map((row) => row.table_name)).toEqual([
      "api_keys",
      "appearances",
      "approved_members",
      "assistants",
      "attachment_usage", "back_office_keys",
      "contextual_updates",
      "conversation_documents",
      "conversation_entries",
      "conversation_images",
      "conversations",
      "dictation_usage",
      "enrollment_requests",
      "house_styles", "installations",
      "knowledge_files",
      "organization_passkeys",
      "organizations",
      "usage_group_limits",
      "usage_holds",
      "usage_records",
    ]);
    expect(
      rows.filter(
        (row) => row.is_nullable !== "NO" || row.data_type !== "uuid",
      ),
    ).toEqual([]);
  });

  it("stores an enrollment public key only together with its binding, each 32 bytes, and request IDs of 32 bytes", async () => {
    await migrate(fresh.url);
    const insert = (publicKey: Buffer | null, binding: Buffer | null) =>
      database.query(
        "INSERT INTO organizations (organization_id, name, monthly_token_limit, enrollment_public_key, enrollment_binding) VALUES (gen_random_uuid(), 'x', 1, $1, $2) RETURNING organization_id",
        [publicKey, binding],
      );
    const [bytes31, bytes32, bytes33] = [
      Buffer.alloc(31),
      Buffer.alloc(32),
      Buffer.alloc(33),
    ];
    const accepted = await Promise.all([
      insert(null, null),
      insert(bytes32, bytes32),
    ]);
    const refused: [Buffer | null, Buffer | null][] = [
      [null, bytes32],
      [bytes32, null],
      [bytes31, bytes32],
      [bytes33, bytes32],
      [bytes32, bytes31],
      [bytes32, bytes33],
    ];
    for (const [publicKey, binding] of refused) {
      await expect(insert(publicKey, binding)).rejects.toThrow(
        "organizations_enrollment_key",
      );
    }
    const organizationID = String(accepted[1]?.rows[0]?.organization_id);
    await expect(
      database.query(
        "INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2)",
        [bytes31, organizationID],
      ),
    ).rejects.toThrow("enrollment_requests_request_id_check");
    await database.query(
      "INSERT INTO enrollment_requests (request_id, organization_id) VALUES ($1, $2)",
      [bytes32, organizationID],
    );
    await database.query(
      "DELETE FROM organizations WHERE organization_id = ANY($1::uuid[])",
      [accepted.map((result) => result.rows[0]?.organization_id)],
    );
    expect(
      (await database.query("SELECT 1 FROM enrollment_requests")).rows,
    ).toEqual([]);
  });

  it("stores a recovery key only with its binding, a pending API key only without a verifier and an active one only with it", async () => {
    await migrate(fresh.url);
    const created = await database.query<{ organization_id: string }>(
      "INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES (gen_random_uuid(), 'x', 1) RETURNING organization_id",
    );
    const organizationID = String(created.rows[0]?.organization_id);
    const [bytes31, bytes32] = [Buffer.alloc(31), Buffer.alloc(32)];
    const setRecovery = (publicKey: Buffer | null, binding: Buffer | null) =>
      database.query(
        "UPDATE organizations SET recovery_public_key = $2, recovery_binding = $3 WHERE organization_id = $1",
        [organizationID, publicKey, binding],
      );
    const refusedRecovery: [Buffer | null, Buffer | null][] = [
      [bytes32, null],
      [null, bytes32],
      [bytes31, bytes32],
      [bytes32, bytes31],
    ];
    for (const [publicKey, binding] of refusedRecovery) {
      await expect(setRecovery(publicKey, binding)).rejects.toThrow(
        "organizations_recovery_key",
      );
    }
    await setRecovery(bytes32, bytes32);
    const insertKey = (verifier: Buffer | null, pendingUntil: string | null) =>
      database.query(
        "INSERT INTO api_keys (key_id, organization_id, name, verifier, pending_until) VALUES ($1, $2, 'x', $3, $4::timestamptz)",
        [
          randomBytes(16).toString("base64url"),
          organizationID,
          verifier,
          pendingUntil,
        ],
      );
    await expect(insertKey(null, null)).rejects.toThrow(
      "api_keys_pending_has_no_verifier",
    );
    await expect(insertKey(bytes32, "2030-01-01T00:00:00Z")).rejects.toThrow(
      "api_keys_pending_has_no_verifier",
    );
    await insertKey(null, "2030-01-01T00:00:00Z");
    await insertKey(bytes32, null);
    await database.query("DELETE FROM api_keys WHERE organization_id = $1", [
      organizationID,
    ]);
    await database.query(
      "DELETE FROM organizations WHERE organization_id = $1",
      [organizationID],
    );
  });

  it("refuses to seal a database that already holds plaintext, and leaves it as it was", async () => {
    const plaintext = isolatedDatabase("wisp_embed_plaintext");
    await plaintext.create();
    const direct = new pg.Pool({ connectionString: plaintext.url, max: 1 });
    try {
      const directory = new URL("../../migrations/", import.meta.url);
      const before = readdirSync(directory)
        .filter((name) => name < "004")
        .sort();
      await direct.query(
        "CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
      );
      for (const name of before) {
        await direct.query(readFileSync(new URL(name, directory), "utf8"));
        await direct.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
          name,
        ]);
      }
      await direct.query(
        "INSERT INTO organizations (organization_id, name, monthly_token_limit) VALUES (gen_random_uuid(), 'Plaintext', 1)",
      );
      await expect(migrate(plaintext.url)).rejects.toThrow(
        "Encryption at rest cannot convert stored plaintext: recreate this database before migrating",
      );
      expect(
        (await direct.query("SELECT name FROM organizations")).rows,
      ).toEqual([{ name: "Plaintext" }]);
      expect(
        (
          await direct.query<{ name: string }>(
            "SELECT name FROM schema_migrations ORDER BY name",
          )
        ).rows.map((row) => row.name),
      ).toEqual(before);
    } finally {
      await direct.end();
      await plaintext.drop();
    }
  });
});
