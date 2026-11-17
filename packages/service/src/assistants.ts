import { randomUUID } from "node:crypto";
import type { Principal } from "./apiKeys.js";
import type { AssistantDocument } from "./assistantDocument.js";
import type { Catalogue } from "./catalogue.js";
import { insertedRow } from "./database.js";
import type { Queryable } from "./database.js";

type Scope = Pick<Principal, "organizationID" | "assistantIDs">;

interface ModelWithdrawal {
  previousModelID: string;
  movedAt: string;
}

export interface StoredAssistant {
  assistantID: string;
  createdAt: string;
  updatedAt: string;
  document: AssistantDocument;
  modelWithdrawal: ModelWithdrawal | null;
}

interface AssistantRow {
  assistant_id: string;
  document: AssistantDocument;
  model_withdrawal: ModelWithdrawal | null;
  created_at: Date;
  updated_at: Date;
}

const columns = "assistant_id, document, model_withdrawal, created_at, updated_at";
const inScope = "organization_id = $1 AND ($2::uuid[] IS NULL OR assistant_id = ANY($2::uuid[]))";

function toAssistant(row: AssistantRow): StoredAssistant {
  let modelWithdrawal: ModelWithdrawal | null = null;
  if (row.model_withdrawal) {
    modelWithdrawal = { previousModelID: row.model_withdrawal.previousModelID, movedAt: new Date(row.model_withdrawal.movedAt).toISOString() };
  }
  return { assistantID: row.assistant_id, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(), document: row.document, modelWithdrawal };
}

export async function createAssistant(db: Queryable, organizationID: string, document: AssistantDocument): Promise<StoredAssistant> {
  const result = await db.query<AssistantRow>(`INSERT INTO assistants (assistant_id, organization_id, document) VALUES ($1, $2, $3) RETURNING ${columns}`, [
    randomUUID(),
    organizationID,
    document,
  ]);
  return toAssistant(insertedRow(result));
}

export async function listAssistants(db: Queryable, scope: Scope): Promise<StoredAssistant[]> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} ORDER BY created_at, assistant_id`, [scope.organizationID, scope.assistantIDs]);
  return rows.map(toAssistant);
}

export async function readAssistant(db: Queryable, scope: Scope, assistantID: string): Promise<StoredAssistant | undefined> {
  const { rows } = await db.query<AssistantRow>(`SELECT ${columns} FROM assistants WHERE ${inScope} AND assistant_id = $3`, [scope.organizationID, scope.assistantIDs, assistantID]);
  return rows.map(toAssistant)[0];
}

export async function replaceAssistant(db: Queryable, scope: Scope, assistantID: string, document: AssistantDocument): Promise<StoredAssistant | undefined> {
  const { rows } = await db.query<AssistantRow>(`UPDATE assistants SET document = $4, model_withdrawal = NULL, updated_at = now() WHERE ${inScope} AND assistant_id = $3 RETURNING ${columns}`, [
    scope.organizationID,
    scope.assistantIDs,
    assistantID,
    document,
  ]);
  return rows.map(toAssistant)[0];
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

/*
 * Moves every Assistant whose model is no longer in the catalogue (or only the
 * given one) to the default model, keeping the first unacknowledged withdrawal
 * notice so a model withdrawn twice still reports the one the Organization chose.
 */
export async function reconcileWithdrawnModels(db: Queryable, catalogue: Catalogue, assistantID: string | null): Promise<void> {
  await db.query(
    `UPDATE assistants
        SET model_withdrawal = COALESCE(model_withdrawal, jsonb_build_object('previousModelID', document->>'model', 'movedAt', now())),
            document = jsonb_set(document, '{model}', to_jsonb($2::text))
      WHERE NOT (document->>'model' = ANY($1::text[])) AND ($3::uuid IS NULL OR assistant_id = $3)`,
    [catalogue.models.map((model) => model.modelID), catalogue.defaultModel.modelID, assistantID],
  );
}

export async function findDocumentForTurn(db: Queryable, assistantID: string): Promise<AssistantDocument | undefined> {
  const { rows } = await db.query<{ document: AssistantDocument }>("SELECT document FROM assistants WHERE assistant_id = $1", [assistantID]);
  return rows[0]?.document;
}
