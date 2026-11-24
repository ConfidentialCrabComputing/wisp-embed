import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { indexerRoute } from "../../src/knowledgeIndexer.js";
import { maxPassagesPerAssistant } from "../../src/knowledgeIndexing.js";
import { sealContent, sealMetadata } from "../../src/knowledgeStore.js";
import type { ServiceLogRecord } from "../../src/log.js";
import { createKeyring } from "../../src/rootKey.js";
import type { RunningService } from "../../src/service.js";
import { call, createTestAssistant, createTestOrganization } from "../helpers/api.js";
import { startFakeProxy } from "../helpers/fakeProxy.js";
import type { FakeProxy } from "../helpers/fakeProxy.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { rootKey, serviceConfig, startTestService, waitFor } from "../helpers/stack.js";

const fresh = isolatedDatabase("wisp_embed_knowledge");
const keyring = createKeyring(rootKey);
const scratch = mkdtempSync(join(tmpdir(), "wisp-knowledge-"));
let database: pg.Pool;
let fake: FakeProxy;
let services: RunningService[] = [];
let logs: ServiceLogRecord[] = [];

async function start(embeddingModelDirectory?: string): Promise<RunningService> {
  const overrides: Parameters<typeof serviceConfig>[1] = { databaseURL: fresh.url };
  if (embeddingModelDirectory) {
    overrides.embeddingModelDirectory = embeddingModelDirectory;
  }
  const service = await startTestService(serviceConfig(fake, overrides), (record) => logs.push(record));
  services.push(service);
  return service;
}

async function setUp(service: RunningService): Promise<{ key: string; organizationID: string; assistantID: string }> {
  const organization = await createTestOrganization(service.url);
  const assistant = await createTestAssistant(service.url, organization.bootstrapKey.key);
  return { key: organization.bootstrapKey.key, organizationID: organization.organizationID, assistantID: assistant.assistantID };
}

function uploadTo(service: RunningService, key: string, assistantID: string, fileID: string, content: string) {
  return call(service.url, "PUT", `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`, { key, body: { name: "guide.md", mediaType: "text/markdown", content } });
}

async function fileState(fileID: string): Promise<{ state: string; passage_count: number } | undefined> {
  const { rows } = await database.query<{ state: string; passage_count: number }>("SELECT state, passage_count FROM knowledge_files WHERE file_id = $1", [fileID]);
  return rows[0];
}

async function revision(assistantID: string): Promise<number> {
  const { rows } = await database.query<{ revision: string }>("SELECT knowledge_revision AS revision FROM assistants WHERE assistant_id = $1", [assistantID]);
  return Number(rows[0]?.revision);
}

async function untilState(fileID: string, state: string): Promise<void> {
  await waitFor(async () => (await fileState(fileID))?.state === state, 10_000);
}

function longMarkdown(sections: number): string {
  return Array.from({ length: sections }, (_, index) => `## Section ${index}\n\n${"Refunds are possible within thirty days of purchase for unused items. ".repeat(12)}`).join("\n\n");
}

function indexerLogs(): ServiceLogRecord[] {
  return logs.filter((record) => record.route === indexerRoute);
}

beforeAll(async () => {
  await fresh.create();
  database = new pg.Pool({ connectionString: fresh.url, max: 2 });
  fake = await startFakeProxy();
});

afterEach(async () => {
  for (const service of services) {
    await service.close();
  }
  services = [];
  logs = [];
});

afterAll(async () => {
  await database.end();
  await fake.close();
  await fresh.drop();
  rmSync(scratch, { recursive: true, force: true });
});

describe("indexing the Knowledge Base", () => {
  it("leaves a file interrupted by a shutdown indexing, and finishes it after a restart", { timeout: 120_000 }, async () => {
    const first = await start();
    const { key, assistantID } = await setUp(first);
    const fileID = randomUUID();
    expect((await uploadTo(first, key, assistantID, fileID, longMarkdown(40))).status).toBe(202);
    await first.close();
    services = [];
    expect(await fileState(fileID)).toEqual({ state: "indexing", passage_count: 0 });
    await start();
    await untilState(fileID, "indexed");
    expect((await fileState(fileID))?.passage_count).toBe(40);
    expect(await revision(assistantID)).toBe(1);
  });

  it("leaves a file indexing when storing its index fails, and finishes it once the database accepts the write", { timeout: 120_000 }, async () => {
    await database.query("CREATE TABLE refuse_index (refuse boolean)");
    await database.query("INSERT INTO refuse_index VALUES (true)");
    await database.query(`CREATE FUNCTION refuse_indexed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.state = 'indexed' AND EXISTS (SELECT 1 FROM refuse_index) THEN RAISE EXCEPTION 'storage refused'; END IF; RETURN NEW; END $$`);
    await database.query("CREATE TRIGGER refuse_indexed BEFORE UPDATE ON knowledge_files FOR EACH ROW EXECUTE FUNCTION refuse_indexed()");
    try {
      const service = await start();
      const { key, assistantID } = await setUp(service);
      const fileID = randomUUID();
      await uploadTo(service, key, assistantID, fileID, "# Short\n\nOne passage.");
      await waitFor(() => indexerLogs().some((record) => "outcome" in record && record.outcome === "internalError"), 10_000);
      expect(await fileState(fileID)).toEqual({ state: "indexing", passage_count: 0 });
      expect(await revision(assistantID)).toBe(0);
      await database.query("DELETE FROM refuse_index");
      await service.close();
      services = [];
      await start();
      await untilState(fileID, "indexed");
      expect(await revision(assistantID)).toBe(1);
    } finally {
      await database.query("DROP TRIGGER refuse_indexed ON knowledge_files; DROP FUNCTION refuse_indexed(); DROP TABLE refuse_index");
    }
  });

  it("marks a file failed without the pinned model, and the revision stays", { timeout: 60_000 }, async () => {
    const service = await start(join(scratch, "no-model"));
    const { key, assistantID } = await setUp(service);
    const fileID = randomUUID();
    await uploadTo(service, key, assistantID, fileID, "# Guide\n\nText.");
    await untilState(fileID, "failed");
    expect(await revision(assistantID)).toBe(0);
    expect(indexerLogs()).toEqual([{ route: indexerRoute, status: 422, durationMs: expect.any(Number), outcome: "knowledgeIndexFailed" }]);
    const listed = await call<{ files: { state: string; passageCount: number }[] }>(service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key });
    expect(listed.body.files).toMatchObject([{ state: "failed", passageCount: 0 }]);
  });

  it("marks a file failed when it would take the Assistant past the passage ceiling", { timeout: 60_000 }, async () => {
    const service = await start();
    const { key, organizationID, assistantID } = await setUp(service);
    const full = { organizationID, assistantID, fileID: randomUUID() };
    await database.query(
      "INSERT INTO knowledge_files (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state, passage_count, passages, vectors) VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, 1, 'indexed', $6, $7, $7)",
      [organizationID, assistantID, full.fileID, sealMetadata(keyring, full, { name: "full.md", mediaType: "text/markdown" }), sealContent(keyring, full, "x"), maxPassagesPerAssistant, Buffer.from("x")],
    );
    const fileID = randomUUID();
    await uploadTo(service, key, assistantID, fileID, "# One more\n\nPassage.");
    await untilState(fileID, "failed");
    expect(await revision(assistantID)).toBe(0);
  });

  it("leaves a file whose stored content does not open indexing, and logs only the outcome", { timeout: 60_000 }, async () => {
    const service = await start();
    const { organizationID, assistantID } = await setUp(service);
    const file = { organizationID, assistantID, fileID: randomUUID() };
    await database.query("INSERT INTO knowledge_files (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state) VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, 5, 'indexing')", [
      organizationID,
      assistantID,
      file.fileID,
      sealMetadata(keyring, file, { name: "moved.md", mediaType: "text/markdown" }),
      sealContent(keyring, { ...file, fileID: randomUUID() }, "moved"),
    ]);
    await service.close();
    services = [];
    await start();
    await waitFor(() => indexerLogs().length > 0);
    expect(indexerLogs()).toEqual([{ route: indexerRoute, status: 500, durationMs: expect.any(Number), outcome: "storedDataIntegrity" }]);
    expect(await fileState(file.fileID)).toEqual({ state: "indexing", passage_count: 0 });
  });

  it("does not bring back a file deleted while it was indexing", { timeout: 120_000 }, async () => {
    const service = await start();
    const { key, assistantID } = await setUp(service);
    const deleted = randomUUID();
    const after = randomUUID();
    await uploadTo(service, key, assistantID, deleted, longMarkdown(30));
    await uploadTo(service, key, assistantID, after, "# After\n\nQueued behind.");
    expect((await call(service.url, "DELETE", `/v1/assistants/${assistantID}/knowledge-base/files/${deleted}`, { key })).status).toBe(204);
    await untilState(after, "indexed");
    expect(await fileState(deleted)).toBeUndefined();
    expect(await revision(assistantID)).toBe(2);
  });
});
