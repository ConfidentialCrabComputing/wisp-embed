import { randomUUID } from "node:crypto";
import type pg from "pg";
import type { Scope } from "./assistants.js";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { openMetadata, sealContent, sealMetadata } from "./knowledgeStore.js";
import type { KnowledgeFileContext } from "./knowledgeStore.js";
import { knowledgeMediaTypes } from "./knowledgeText.js";
import type { KnowledgeMediaType } from "./knowledgeText.js";
import type { Keyring } from "./rootKey.js";

export const maxFileBytes = 5 * 1024 * 1024;

const maxKnowledgeBaseBytes = 50 * 1024 * 1024;

const maxFilesPerAssistant = 1_000;

export const maxNameCharacters = 255;

const allowedControls = new Set([0x09, 0x0a, 0x0d]);

export interface KnowledgeUpload {
  name: string;
  mediaType: string;
  content: string;
}

export interface KnowledgeFile {
  fileID: string;
  name: string;
  mediaType: KnowledgeMediaType;
  bytes: number;
  state: "indexing" | "indexed" | "failed";
  passageCount: number;
  createdAt: string;
  updatedAt: string;
}

export type UploadOutcome =
  | { kind: "created"; file: KnowledgeFile; uploadID: string }
  | { kind: "existing"; file: KnowledgeFile }
  | { kind: "assistantNotFound" | "unsupportedFormat" | "fileTooLarge" | "knowledgeBaseFull" }
  | { kind: "invalid"; path: string; message: string };

interface FileRow {
  organization_id: string;
  assistant_id: string;
  file_id: string;
  metadata: Buffer;
  byte_size: number;
  state: KnowledgeFile["state"];
  passage_count: number;
  created_at: Date;
  updated_at: Date;
}

const fileColumns = "f.organization_id, f.assistant_id, f.file_id, f.metadata, f.byte_size, f.state, f.passage_count, f.created_at, f.updated_at";
const inScope = "a.organization_id = $1 AND ($2::uuid[] IS NULL OR a.assistant_id = ANY($2::uuid[])) AND a.assistant_id = $3";

function hasForbiddenControl(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x20 && !allowedControls.has(code)) {
      return true;
    }
  }
  return false;
}

function toFile(keyring: Keyring, row: FileRow): KnowledgeFile {
  const metadata = openMetadata(keyring, { organizationID: row.organization_id, assistantID: row.assistant_id, fileID: row.file_id }, row.metadata);
  return {
    fileID: row.file_id,
    name: metadata.name,
    mediaType: metadata.mediaType,
    bytes: row.byte_size,
    state: row.state,
    passageCount: row.passage_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function assistantInScope(db: Queryable, scope: Scope, assistantID: string): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM assistants a WHERE ${inScope}`, [scope.organizationID, scope.assistantIDs, assistantID]);
  return rows.length === 1;
}

async function lockAssistant(db: Queryable, scope: Scope, assistantID: string): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM assistants a WHERE ${inScope} FOR UPDATE`, [scope.organizationID, scope.assistantIDs, assistantID]);
  return rows.length === 1;
}

export async function raiseRevision(db: Queryable, assistantID: string): Promise<void> {
  await db.query("UPDATE assistants SET knowledge_revision = knowledge_revision + 1 WHERE assistant_id = $1", [assistantID]);
}

function isMediaType(value: string): value is KnowledgeMediaType {
  return (knowledgeMediaTypes as readonly string[]).includes(value);
}

function refusal(upload: KnowledgeUpload, bytes: number): UploadOutcome | undefined {
  if (bytes > maxFileBytes) {
    return { kind: "fileTooLarge" };
  }
  if (hasForbiddenControl(upload.content)) {
    return { kind: "invalid", path: "content", message: "Control characters other than tab, line feed and carriage return are not allowed" };
  }
  if (/\p{Cs}/u.test(upload.content)) {
    return { kind: "invalid", path: "content", message: "The content must be well-formed Unicode, without unpaired surrogates" };
  }
  const characters = [...upload.name.slice(0, 2 * maxNameCharacters + 2)].length;
  if (characters < 1 || characters > maxNameCharacters || upload.name.includes("\u0000")) {
    return { kind: "invalid", path: "name", message: "The name must be 1 to 255 characters without NUL" };
  }
  if (/\p{Cs}/u.test(upload.name)) {
    return { kind: "invalid", path: "name", message: "The name must be well-formed Unicode, without unpaired surrogates" };
  }
  return undefined;
}

/*
 * Stores an uploaded file as indexing, under its Assistant's row lock: a file
 * already stored under this id is returned unchanged, before any other check;
 * then the format, size, characters and name are checked, and the Assistant's
 * files in every state may not pass maxKnowledgeBaseBytes together nor number
 * more than maxFilesPerAssistant. Each stored upload gets its own uploadID, so
 * a job for a file deleted and uploaded again under the same id never touches
 * the new one.
 */
export async function uploadFile(pool: pg.Pool, keyring: Keyring, scope: Scope, assistantID: string, fileID: string, upload: KnowledgeUpload): Promise<UploadOutcome> {
  return inTransaction(pool, async (client) => {
    if (!(await lockAssistant(client, scope, assistantID))) {
      return { kind: "assistantNotFound" };
    }
    const context: KnowledgeFileContext = { organizationID: scope.organizationID, assistantID, fileID };
    const existing = await client.query<FileRow>(`SELECT ${fileColumns} FROM knowledge_files f WHERE f.organization_id = $1 AND f.assistant_id = $2 AND f.file_id = $3`, [scope.organizationID, assistantID, fileID]);
    const stored = existing.rows[0];
    if (stored) {
      return { kind: "existing", file: toFile(keyring, stored) };
    }
    const mediaType = upload.mediaType;
    if (!isMediaType(mediaType)) {
      return { kind: "unsupportedFormat" };
    }
    const bytes = Buffer.byteLength(upload.content, "utf8");
    const refused = refusal(upload, bytes);
    if (refused) {
      return refused;
    }
    const { rows } = await client.query<{ used: string; files: string }>(
      "SELECT coalesce(sum(byte_size), 0)::bigint AS used, count(*) AS files FROM knowledge_files WHERE organization_id = $1 AND assistant_id = $2",
      [scope.organizationID, assistantID],
    );
    if (Number(rows[0]?.used ?? 0) + bytes > maxKnowledgeBaseBytes || Number(rows[0]?.files ?? 0) >= maxFilesPerAssistant) {
      return { kind: "knowledgeBaseFull" };
    }
    const uploadID = randomUUID();
    const metadata = sealMetadata(keyring, context, { name: upload.name, mediaType });
    const inserted = await client.query<FileRow>(
      `INSERT INTO knowledge_files AS f (organization_id, assistant_id, file_id, upload_id, metadata, content, byte_size, state) VALUES ($1, $2, $3, $4, $5, $6, $7, 'indexing') RETURNING ${fileColumns}`,
      [scope.organizationID, assistantID, fileID, uploadID, metadata, sealContent(keyring, context, upload.content), bytes],
    );
    return { kind: "created", file: toFile(keyring, insertedRow(inserted)), uploadID };
  });
}

export async function listFiles(db: Queryable, keyring: Keyring, scope: Scope, assistantID: string): Promise<{ revision: number; files: KnowledgeFile[] } | undefined> {
  const { rows } = await db.query<{ revision: string; file_id: string | null } & Omit<FileRow, "file_id">>(
    `SELECT a.knowledge_revision AS revision, ${fileColumns} FROM assistants a LEFT JOIN knowledge_files f ON f.organization_id = a.organization_id AND f.assistant_id = a.assistant_id
      WHERE ${inScope} ORDER BY f.created_at DESC, f.file_id DESC`,
    [scope.organizationID, scope.assistantIDs, assistantID],
  );
  const [first] = rows;
  if (!first) {
    return undefined;
  }
  const files = rows.flatMap((row) => {
    if (row.file_id === null) {
      return [];
    }
    return [toFile(keyring, { ...row, file_id: row.file_id })];
  });
  return { revision: Number(first.revision), files };
}

export async function deleteFile(pool: pg.Pool, scope: Scope, assistantID: string, fileID: string): Promise<"deleted" | "assistantNotFound" | "fileNotFound"> {
  return inTransaction(pool, async (client) => {
    if (!(await lockAssistant(client, scope, assistantID))) {
      return "assistantNotFound";
    }
    const { rowCount } = await client.query("DELETE FROM knowledge_files WHERE organization_id = $1 AND assistant_id = $2 AND file_id = $3", [scope.organizationID, assistantID, fileID]);
    if (rowCount === 0) {
      return "fileNotFound";
    }
    await raiseRevision(client, assistantID);
    return "deleted";
  });
}
