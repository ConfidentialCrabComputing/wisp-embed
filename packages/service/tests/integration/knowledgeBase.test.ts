import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { maxFileBytes } from "../../src/knowledgeFiles.js";
import { call, createTestAssistant, createTestKey, createTestOrganization } from "../helpers/api.js";
import { isolatedDatabase } from "../helpers/isolatedDatabase.js";
import { startStack, waitFor } from "../helpers/stack.js";
import type { Stack } from "../helpers/stack.js";

interface KnowledgeFile {
  fileID: string;
  name: string;
  mediaType: string;
  bytes: number;
  state: string;
  passageCount: number;
  createdAt: string;
  updatedAt: string;
}

interface KnowledgeBase {
  revision: number;
  files: KnowledgeFile[];
}

const fresh = isolatedDatabase("wisp_embed_knowledge_api");
let stack: Stack;
let database: pg.Pool;

function filePath(assistantID: string, fileID: string): string {
  return `/v1/assistants/${assistantID}/knowledge-base/files/${fileID}`;
}

function upload(assistantID: string, fileID: string, body: unknown, key = stack.key) {
  return call<KnowledgeFile & { error?: string }>(stack.service.url, "PUT", filePath(assistantID, fileID), { key, body });
}

async function knowledgeBase(assistantID = stack.assistant.assistantID, key = stack.key): Promise<KnowledgeBase> {
  return (await call<KnowledgeBase>(stack.service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key })).body;
}

async function untilSettled(assistantID: string, fileID: string): Promise<KnowledgeFile> {
  let found: KnowledgeFile | undefined;
  await waitFor(async () => {
    found = (await knowledgeBase(assistantID)).files.find((file) => file.fileID === fileID);
    return found !== undefined && found.state !== "indexing";
  }, 1_500);
  return found as KnowledgeFile;
}

async function storedFiles(assistantID: string): Promise<number> {
  const { rows } = await database.query<{ count: string }>("SELECT count(*) FROM knowledge_files WHERE assistant_id = $1", [assistantID]);
  return Number(rows[0]?.count);
}

function emptyHTML(bytes: number): string {
  const wrapper = "<script></script>";
  return `<script>${"x".repeat(bytes - wrapper.length)}</script>`;
}

describe("the Knowledge Base API", () => {
  beforeAll(async () => {
    await fresh.create();
    stack = await startStack({ databaseURL: fresh.url });
    database = new pg.Pool({ connectionString: fresh.url, max: 2 });
  });

  afterAll(async () => {
    await database.end();
    await stack.close();
    await fresh.drop();
  });

  it("indexes Markdown, plain text and HTML, raising the revision once per file", async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const files = [
      { name: "refunds.md", mediaType: "text/markdown", content: "Refunds\n=======\n\nWithin 30 days.\n\n## Exceptions\n\nGift cards.\n", passages: 2 },
      { name: "notes.txt", mediaType: "text/plain", content: "First paragraph.\n\nSecond paragraph.", passages: 1 },
      { name: "plans.html", mediaType: "text/html", content: "<h1>Plans &amp; prices</h1><p>Basic</p><script>secret()</script><h2>Pro</h2><p>Nine</p>", passages: 2 },
      { name: "empty.md", mediaType: "text/markdown", content: "", passages: 0 },
    ];
    for (const [index, file] of files.entries()) {
      const fileID = randomUUID();
      const uploaded = await upload(assistantID, fileID, { name: file.name, mediaType: file.mediaType, content: file.content });
      expect(uploaded, file.name).toMatchObject({ status: 202, body: { fileID, name: file.name, mediaType: file.mediaType, bytes: Buffer.byteLength(file.content), state: "indexing", passageCount: 0 } });
      expect(await untilSettled(assistantID, fileID), file.name).toMatchObject({ state: "indexed", passageCount: file.passages });
      expect((await knowledgeBase(assistantID)).revision, file.name).toBe(index + 1);
    }
    const listed = await knowledgeBase(assistantID);
    expect(listed.files.map((file) => file.name)).toEqual(["empty.md", "plans.html", "notes.txt", "refunds.md"]);
    expect(Object.keys(listed.files[0] ?? {}).sort()).toEqual(["bytes", "createdAt", "fileID", "mediaType", "name", "passageCount", "state", "updatedAt"]);
  });

  it("returns the stored file for a repeated id, without a duplicate or another revision", async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const fileID = randomUUID();
    const body = { name: "faq.md", mediaType: "text/markdown", content: "# FAQ\n\nYes." };
    expect((await upload(assistantID, fileID, body)).status).toBe(202);
    const indexed = await untilSettled(assistantID, fileID);
    for (const repeated of [body, { ...body, name: "other.md", content: "Changed." }, { ...body, mediaType: "application/pdf", content: "ding\u0007" }]) {
      const again = await upload(assistantID, fileID, repeated);
      expect(again).toMatchObject({ status: 200, body: indexed });
    }
    expect(await storedFiles(assistantID)).toBe(1);
    expect((await knowledgeBase(assistantID)).revision).toBe(1);
  });

  it("refuses an unsupported format, a file over 5 MiB, control characters and bad names, storing nothing", async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const refused: [unknown, number, unknown][] = [
      [{ name: "a.pdf", mediaType: "application/pdf", content: "%PDF" }, 415, { error: "unsupportedFormat" }],
      [{ name: "big.txt", mediaType: "text/plain", content: "é".repeat(maxFileBytes / 2 + 1) }, 413, { error: "fileTooLarge" }],
      [{ name: "bell.txt", mediaType: "text/plain", content: "ding\u0007" }, 400, { error: "invalidRequest", issues: [{ path: "content", message: expect.any(String) }] }],
      [{ name: "lone.txt", mediaType: "text/plain", content: "half \ud800 of a pair" }, 400, { error: "invalidRequest", issues: [{ path: "content", message: expect.any(String) }] }],
      [{ name: "😀".repeat(300_000), mediaType: "text/plain", content: "x" }, 400, { error: "invalidRequest", issues: [{ path: "name", message: expect.any(String) }] }],
      [{ name: "", mediaType: "text/plain", content: "x" }, 400, { error: "invalidRequest", issues: [{ path: "name", message: expect.any(String) }] }],
      [{ name: "n".repeat(256), mediaType: "text/plain", content: "x" }, 400, { error: "invalidRequest" }],
      [{ name: "a\u0000b", mediaType: "text/plain", content: "x" }, 400, { error: "invalidRequest" }],
      [{ name: "half \ud800.txt", mediaType: "text/plain", content: "x" }, 400, { error: "invalidRequest", issues: [{ path: "name", message: expect.any(String) }] }],
      [{ name: "a.txt", mediaType: "text/plain", content: "x", extra: true }, 400, { error: "invalidRequest" }],
      [{ name: "a.txt", mediaType: "text/plain" }, 400, { error: "invalidRequest" }],
    ];
    for (const [body, status, answer] of refused) {
      expect(await upload(assistantID, randomUUID(), body), JSON.stringify(body).slice(0, 60)).toMatchObject({ status, body: answer });
    }
    expect(await knowledgeBase(assistantID)).toEqual({ revision: 0, files: [] });
    expect(await upload(assistantID, randomUUID(), { name: "ok.txt", mediaType: "text/plain", content: "tab\tline\ncarriage\r\n" })).toMatchObject({ status: 202 });
    expect(await storedFiles(assistantID)).toBe(1);
  });

  it("holds 50 MiB of files per Assistant, in every state, even for concurrent uploads", { timeout: 60_000 }, async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const full = { name: "full.html", mediaType: "text/html", content: emptyHTML(maxFileBytes) };
    for (let index = 0; index < 9; index += 1) {
      expect((await upload(assistantID, randomUUID(), full)).status).toBe(202);
    }
    const racing = await Promise.all([upload(assistantID, randomUUID(), full), upload(assistantID, randomUUID(), full)]);
    expect(racing.map((answer) => answer.status).sort()).toEqual([202, 409]);
    expect(racing.find((answer) => answer.status === 409)?.body).toEqual({ error: "knowledgeBaseFull" });
    expect(await upload(assistantID, randomUUID(), { name: "one.txt", mediaType: "text/plain", content: "x" })).toMatchObject({ status: 409, body: { error: "knowledgeBaseFull" } });
    expect(await storedFiles(assistantID)).toBe(10);
    await waitFor(async () => (await knowledgeBase(assistantID)).files.every((file) => file.state === "indexed"), 1_500);
    expect((await knowledgeBase(assistantID)).revision).toBe(10);
  });

  it("holds at most 1,000 files per Assistant, empty ones included", async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const { rows } = await database.query<{ organization_id: string }>("SELECT organization_id FROM assistants WHERE assistant_id = $1", [assistantID]);
    await database.query(
      "INSERT INTO knowledge_files (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state) SELECT $1, $2, gen_random_uuid(), gen_random_uuid(), '\\x00', '\\x00', 0, 'failed' FROM generate_series(1, 999)",
      [rows[0]?.organization_id, assistantID],
    );
    const empty = { name: "empty.txt", mediaType: "text/plain", content: "" };
    expect((await upload(assistantID, randomUUID(), empty)).status).toBe(202);
    expect(await upload(assistantID, randomUUID(), empty)).toMatchObject({ status: 409, body: { error: "knowledgeBaseFull" } });
    expect(await storedFiles(assistantID)).toBe(1_000);
  });

  it("deletes a file with its passages and vectors and raises the revision", async () => {
    const assistantID = (await createTestAssistant(stack.service.url, stack.key)).assistantID;
    const fileID = randomUUID();
    await upload(assistantID, fileID, { name: "gone.md", mediaType: "text/markdown", content: "# Gone\n\nSoon." });
    await untilSettled(assistantID, fileID);
    expect((await call(stack.service.url, "DELETE", filePath(assistantID, fileID), { key: stack.key })).status).toBe(204);
    expect(await knowledgeBase(assistantID)).toEqual({ revision: 2, files: [] });
    expect(await storedFiles(assistantID)).toBe(0);
    expect(await call(stack.service.url, "DELETE", filePath(assistantID, fileID), { key: stack.key })).toMatchObject({ status: 404, body: { error: "knowledgeFileNotFound" } });
    expect((await knowledgeBase(assistantID)).revision).toBe(2);
  });

  it("answers 404 for an Assistant of another Organization, outside the key's scope, unknown or malformed, and for a malformed file id", async () => {
    const assistantID = stack.assistant.assistantID;
    const other = await createTestOrganization(stack.service.url);
    const otherAssistant = await createTestAssistant(stack.service.url, stack.key);
    const scoped = await createTestKey(stack.service.url, stack.key, { name: "scoped", assistantIDs: [otherAssistant.assistantID] });
    const fileID = randomUUID();
    const body = { name: "a.txt", mediaType: "text/plain", content: "x" };
    for (const [key, target] of [[other.bootstrapKey.key, assistantID], [scoped.key, assistantID], [stack.key, randomUUID()], [stack.key, "not-a-uuid"]] as const) {
      const answers = [
        await upload(target, fileID, body, key),
        await call(stack.service.url, "GET", `/v1/assistants/${target}/knowledge-base`, { key }),
        await call(stack.service.url, "DELETE", filePath(target, fileID), { key }),
      ];
      expect(answers.map((answer) => [answer.status, answer.body])).toEqual(Array.from({ length: 3 }, () => [404, { error: "assistantNotFound" }]));
    }
    expect(await upload(assistantID, "not-a-uuid", body)).toMatchObject({ status: 404, body: { error: "knowledgeFileNotFound" } });
    expect(await call(stack.service.url, "DELETE", filePath(assistantID, "not-a-uuid"), { key: stack.key })).toMatchObject({ status: 404, body: { error: "knowledgeFileNotFound" } });
    expect(await call(stack.service.url, "GET", `/v1/assistants/${assistantID}/knowledge-base`, { key: "wsp_nope" })).toMatchObject({ status: 401 });
    expect((await upload(otherAssistant.assistantID, randomUUID(), body, scoped.key)).status).toBe(202);
  });
});
