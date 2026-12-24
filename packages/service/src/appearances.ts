import { defaultPresentation, presentationSchema, publishedPresentationSchema } from "@usewisp/embed-protocol/installation";
import type { Appearance, Presentation } from "@usewisp/embed-protocol/installation";
import { z } from "zod";
import type { Queryable } from "./database.js";
import { appearanceData } from "./recordData.js";
import type { Keyring } from "./rootKey.js";
import { openJSON, sealJSON } from "./sealedBox.js";

const documentSchema = z.strictObject({ draft: presentationSchema, published: publishedPresentationSchema.nullable() });

type AppearanceDocument = z.output<typeof documentSchema>;

interface AppearanceRow {
  assistant_id: string;
  organization_id: string;
  document: Buffer;
  updated_at: Date;
}

export interface AssistantReference {
  organizationID: string;
  assistantID: string;
}

const columns = "assistant_id, organization_id, document, updated_at";

function toAppearance(keyring: Keyring, row: AppearanceRow): Appearance {
  const document = openJSON(keyring.organizationKey(row.organization_id), row.document, appearanceData(row.organization_id, row.assistant_id), documentSchema);
  return { assistantID: row.assistant_id, ...document, updatedAt: row.updated_at.toISOString() };
}

export async function readAppearance(db: Queryable, keyring: Keyring, assistant: AssistantReference): Promise<Appearance | undefined> {
  const { rows } = await db.query<AppearanceRow>(`SELECT ${columns} FROM appearances WHERE organization_id = $1 AND assistant_id = $2`, [assistant.organizationID, assistant.assistantID]);
  return rows.map((row) => toAppearance(keyring, row))[0];
}

export async function readAppearanceOrDefault(db: Queryable, keyring: Keyring, assistant: AssistantReference, name: string): Promise<Appearance> {
  const stored = await readAppearance(db, keyring, assistant);
  return stored ?? { assistantID: assistant.assistantID, draft: defaultPresentation(name), published: null, updatedAt: null };
}

/*
 * Writes the appearance only over the version the Member reviewed: the one
 * with that updatedAt, or none at all when it was still the default.
 */
export async function writeAppearance(db: Queryable, keyring: Keyring, assistant: AssistantReference, document: AppearanceDocument, ifUpdatedAt: string | null): Promise<Appearance | undefined> {
  const { organizationID, assistantID } = assistant;
  const sealed = sealJSON(keyring.organizationKey(organizationID), document, appearanceData(organizationID, assistantID));
  if (ifUpdatedAt === null) {
    const { rows } = await db.query<AppearanceRow>(`INSERT INTO appearances (organization_id, assistant_id, document) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING ${columns}`, [organizationID, assistantID, sealed]);
    return rows.map((row) => toAppearance(keyring, row))[0];
  }
  const { rows } = await db.query<AppearanceRow>(
    `UPDATE appearances SET document = $3, updated_at = greatest(now(), date_trunc('milliseconds', updated_at) + interval '1 millisecond') WHERE organization_id = $1 AND assistant_id = $2 AND date_trunc('milliseconds', updated_at) = $4::timestamptz RETURNING ${columns}`,
    [organizationID, assistantID, sealed, ifUpdatedAt],
  );
  return rows.map((row) => toAppearance(keyring, row))[0];
}

export function nextPublished(appearance: Appearance): { version: number; publishedAt: string; presentation: Presentation } {
  return { version: (appearance.published?.version ?? 0) + 1, publishedAt: new Date().toISOString(), presentation: appearance.draft };
}
