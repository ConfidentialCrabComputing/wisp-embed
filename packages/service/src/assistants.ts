import { randomUUID } from "node:crypto";
import type pg from "pg";
import { z } from "zod";
import type { Principal } from "./apiKeys.js";
import { storedDocumentSchema } from "./assistantDocument.js";
import type { AssistantDocument, AssistantLimits } from "./assistantDocument.js";
import type { Catalogue } from "./catalogue.js";
import { insertedRow, inTransaction } from "./database.js";
import type { Queryable } from "./database.js";
import { assistantDocumentData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openJSON, sealJSON, StoredDataIntegrityError } from "./sealedBox.js";

export type Scope = Pick<Principal, "organizationID" | "assistantIDs">;

const assistantPayloadSchema = z.strictObject({
  document: storedDocumentSchema,
  modelWithdrawal: z.strictObject({ previousModelID: z.string().min(1), movedAt: z.iso.datetime() }).nullable(),
});

type AssistantPayload = z.output<typeof assistantPayloadSchema>;

export interface StoredAssistant extends AssistantPayload {
  assistantID: string;
  knowledgeRevision: number;
  createdAt: string;
  updatedAt: string;
}

interface AssistantRow {
  organization_id: string;
  assistant_id: string;
  document: Buffer;
  knowledge_revision: string;
  created_at: Date;
  updated_at: Date;
}

const columns = "organization_id, assistant_id, document, knowledge_revision, created_at, updated_at";
const joinedColumns = columns.split(", ").map((column) => `a.${column}`).join(", ");
const inScope = "organization_id = $1 AND ($2::uuid[] IS NULL OR assistant_id = ANY($2::uuid[]))";

/*
 * An Assistant document is sealed without realtimeDictation or
 * cancelOnDisconnect while it is off, and without access while it is
 * endUser, so an image from before that setting, whose schema is strict,
 * still reads it; the schema reads a missing field as the default.
 */
function sealAssistant(keyring: Keyring, organizationID: string, assistantID: string, payload: AssistantPayload): Buffer {
  const { realtimeDictation, cancelOnDisconnect, access, ...rest } = payload.document;
  const document: Partial<AssistantDocument> = rest;
  if (access !== "endUser") {
    document.access = access;
  }
  if (realtimeDictation) {
    document.realtimeDictation = true;
  }
  if (cancelOnDisconnect) {
    document.cancelOnDisconnect = true;
  }
  const stored = { ...payload, document };
  return sealJSON(keyring.organizationKey(organizationID), stored, assistantDocumentData(organizationID, assistantID));
}

function openAssistant(keyring: Keyring, row: AssistantRow): AssistantPayload {
  return openJSON(keyring.organizationKey(row.organization_id), row.document, assistantDocumentData(row.organization_id, row.assistant_id), assistantPayloadSchema);
}

function toAssistant(keyring: Keyring, row: AssistantRow): StoredAssistant {
  return {
    assistantID: row.assistant_id,
    knowledgeRevision: Number(row.knowledge_revision),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...openAssistant(keyring, row),
  };
}

export async function createAssistant(db: Queryable, keyring: Keyring, organizationID: string, document: AssistantDocument): Promise<StoredAssistant> {
  const assistantID = randomUUID();
  const result = await db.query<AssistantRow>(`INSERT INTO assistants (assistant_id, organization_id, document) VALUES ($1, $2, $3) RETURNING ${columns}`, [
    assistantID,
    organizationID,
    sealAssistant(keyring, organizationID, assistantID, { document, modelWithdrawal: null }),
  ]);
  return toAssistant(keyring, insertedRow(result));
}

export async function listAssistants(db: Queryable, keyring: Keyring, scope: Scope): Promise<StoredAssistant[]> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} ORDER BY created_at, assistant_id`, [scope.organizationID, scope.assistantIDs]);
  return rows.map((row) => toAssistant(keyring, row));
}

export type AssistantLimitsRead = { assistantID: string; limits: AssistantLimits } | { assistantID: string; unreadable: true };

/*
 * Reads the limits of every Assistant in scope. A document that fails its
 * integrity check is named unreadable, so one damaged Assistant does not hide
 * the others; any other failure is thrown.
 */
export async function listAssistantLimits(db: Queryable, keyring: Keyring, scope: Scope): Promise<AssistantLimitsRead[]> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} ORDER BY created_at, assistant_id`, [scope.organizationID, scope.assistantIDs]);
  return rows.map((row) => {
    try {
      return { assistantID: row.assistant_id, limits: openAssistant(keyring, row).document.limits };
    } catch (error) {
      rethrowUnlessDamaged(error);
      return { assistantID: row.assistant_id, unreadable: true };
    }
  });
}

export async function readAssistant(db: Queryable, keyring: Keyring, scope: Scope, assistantID: string): Promise<StoredAssistant | undefined> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} AND assistant_id = $3`, [scope.organizationID, scope.assistantIDs, assistantID]);
  return rows.map((row) => toAssistant(keyring, row))[0];
}

/*
 * Reads an Assistant for a replacement. A row whose document no longer opens
 * answers the updatedAt of that same row, so that a repair is written only
 * over the version it found unreadable.
 */
export async function readReplaced(db: Queryable, keyring: Keyring, scope: Scope, assistantID: string): Promise<StoredAssistant | { unreadableAt: string } | undefined> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} AND assistant_id = $3`, [scope.organizationID, scope.assistantIDs, assistantID]);
  const [row] = rows;
  if (!row) {
    return undefined;
  }
  try {
    return toAssistant(keyring, row);
  } catch (error) {
    if (error instanceof StoredDataIntegrityError) {
      return { unreadableAt: row.updated_at.toISOString() };
    }
    throw error;
  }
}

export interface PublicAssistant {
  organizationID: string;
  organizationApproved: boolean;
  assistant: StoredAssistant;
}

export async function readPublicAssistant(db: Queryable, keyring: Keyring, assistantID: string): Promise<PublicAssistant | undefined> {
  const { rows } = await db.query<AssistantRow & { approved: boolean }>(
    `SELECT ${joinedColumns}, o.approved_at IS NOT NULL AS approved FROM assistants a JOIN organizations o USING (organization_id) WHERE a.assistant_id = $1`,
    [assistantID],
  );
  return rows.map((row) => ({ organizationID: row.organization_id, organizationApproved: row.approved, assistant: toAssistant(keyring, row) }))[0];
}

/*
 * Replaces an Assistant's document. With ifUpdatedAt, the replacement is
 * written only while the stored updatedAt, to the millisecond as the API
 * gives it, is that value; otherwise the result is "changed" and nothing is
 * written, so a save never silently replaces a version its writer never saw.
 * Each write moves updatedAt at least one millisecond on, so two versions
 * never share an updatedAt even when the clock repeats a millisecond.
 */
export async function replaceAssistant(db: Queryable, keyring: Keyring, scope: Scope, assistantID: string, document: AssistantDocument, ifUpdatedAt?: string, modelWithdrawal: AssistantPayload["modelWithdrawal"] = null): Promise<StoredAssistant | "changed" | undefined> {
  const { rows } = await db.query<AssistantRow>(`UPDATE assistants SET document = $4, updated_at = greatest(now(), date_trunc('milliseconds', updated_at) + interval '1 millisecond') WHERE ${inScope} AND assistant_id = $3 AND ($5::timestamptz IS NULL OR date_trunc('milliseconds', updated_at) = $5::timestamptz) RETURNING ${columns}`, [
    scope.organizationID,
    scope.assistantIDs,
    assistantID,
    sealAssistant(keyring, scope.organizationID, assistantID, { document, modelWithdrawal }),
    ifUpdatedAt ?? null,
  ]);
  const replaced = rows.map((row) => toAssistant(keyring, row))[0];
  if (replaced || ifUpdatedAt === undefined) {
    return replaced;
  }
  const { rows: found } = await db.query(`SELECT 1 FROM assistants WHERE ${inScope} AND assistant_id = $3`, [scope.organizationID, scope.assistantIDs, assistantID]);
  if (found.length > 0) {
    return "changed";
  }
  return undefined;
}

export async function deleteAssistant(db: Queryable, scope: Scope, assistantID: string): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM assistants WHERE ${inScope} AND assistant_id = $3`, [scope.organizationID, scope.assistantIDs, assistantID]);
  return rowCount === 1;
}

export async function allInOrganization(db: Queryable, organizationID: string, assistantIDs: string[]): Promise<boolean> {
  const { rows } = await db.query<{ found: number }>("SELECT count(*)::int AS found FROM assistants WHERE organization_id = $1 AND assistant_id = ANY($2::uuid[])", [
    organizationID,
    assistantIDs,
  ]);
  return rows[0]?.found === assistantIDs.length;
}

function withdrawnPayload(keyring: Keyring, catalogue: Catalogue, row: AssistantRow): AssistantPayload | undefined {
  const payload = openAssistant(keyring, row);
  if (catalogue.find(payload.document.model)) {
    return undefined;
  }
  return payload;
}

function rethrowUnlessDamaged(error: unknown): void {
  if (!(error instanceof StoredDataIntegrityError)) {
    throw error;
  }
}

function isIntactAndWithdrawn(keyring: Keyring, catalogue: Catalogue, row: AssistantRow): boolean {
  try {
    return withdrawnPayload(keyring, catalogue, row) !== undefined;
  } catch (error) {
    rethrowUnlessDamaged(error);
    return false;
  }
}

/*
 * Moves an Assistant whose model is no longer in the catalogue to the default
 * model under its row lock, keeping the first unacknowledged withdrawal notice
 * so a model withdrawn twice still reports the one the Organization chose.
 */
export async function reconcileWithdrawnModel(pool: pg.Pool, keyring: Keyring, catalogue: Catalogue, assistantID: string): Promise<void> {
  const defaultModel = catalogue.defaultModel;
  if (!defaultModel) {
    return;
  }
  await inTransaction(pool, async (client) => {
    const [row] = (await client.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE assistant_id = $1 FOR UPDATE`, [assistantID])).rows;
    if (!row) {
      return;
    }
    const stored = withdrawnPayload(keyring, catalogue, row);
    if (!stored) {
      return;
    }
    const modelWithdrawal = stored.modelWithdrawal ?? { previousModelID: stored.document.model, movedAt: new Date().toISOString() };
    const moved = { document: { ...stored.document, model: defaultModel.modelID }, modelWithdrawal };
    await client.query("UPDATE assistants SET document = $3, updated_at = greatest(now(), date_trunc('milliseconds', updated_at) + interval '1 millisecond') WHERE organization_id = $1 AND assistant_id = $2", [
      row.organization_id,
      row.assistant_id,
      sealAssistant(keyring, row.organization_id, row.assistant_id, moved),
    ]);
  });
}

/*
 * Reconciles every Assistant after each change of the catalogue. One whose stored document fails its
 * integrity check is left as it is, for every read of it to refuse, rather
 * than stopping the service.
 */
export async function reconcileWithdrawnModels(pool: pg.Pool, keyring: Keyring, catalogue: Catalogue): Promise<void> {
  if (!catalogue.defaultModel) {
    return;
  }
  const { rows } = await pool.query<AssistantRow>(`SELECT ${columns} FROM assistants`);
  for (const row of rows.filter((candidate) => isIntactAndWithdrawn(keyring, catalogue, candidate))) {
    await reconcileWithdrawnModel(pool, keyring, catalogue, row.assistant_id).catch(rethrowUnlessDamaged);
  }
}

export type RetentionPolicy = { retentionMinutes: number } | { unreadable: true };

export async function retentionPolicy(db: Queryable, keyring: Keyring, assistantID: string): Promise<RetentionPolicy | undefined> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE assistant_id = $1`, [assistantID]);
  const row = rows[0];
  if (row === undefined) {
    return undefined;
  }
  try {
    return { retentionMinutes: openAssistant(keyring, row).document.retentionMinutes };
  } catch (error) {
    rethrowUnlessDamaged(error);
    return { unreadable: true };
  }
}
