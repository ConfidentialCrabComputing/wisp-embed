import type pg from "pg";
import { conversationInScope, joinedInScope, joinEntries, scopeParameters } from "./conversations.js";
import type { StoredEntry } from "./conversations.js";
import { inTransaction, insertedRow } from "./database.js";
import type { Queryable } from "./database.js";
import { describedImages, openEntry, openImage, sealImage } from "./entryCodec.js";
import type { ConversationScope, ImageDescription, StoredImage } from "./entryCodec.js";
import { StoredDataIntegrityError } from "./sealedBox.js";

interface ImageRow {
  sequence: number;
  position: number;
  content: Buffer;
}

const joinImages = "i.conversation_id = c.conversation_id AND i.organization_id = c.organization_id";

function matches(image: StoredImage, description: ImageDescription | undefined): boolean {
  return description !== undefined && image.mediaType === description.mediaType && image.bytes.length === description.byteLength;
}

export async function appendImages(db: Queryable, scope: ConversationScope, conversationID: string, sequence: number, images: StoredImage[]): Promise<void> {
  for (const [position, image] of images.entries()) {
    insertedRow(
      await db.query(
        `INSERT INTO conversation_images (conversation_id, sequence, position, organization_id, content)
         SELECT conversation_id, $5, $6, organization_id, $7 FROM conversations WHERE ${conversationInScope} RETURNING position`,
        [...scopeParameters(scope), conversationID, sequence, position, sealImage({ ...scope, conversationID, sequence, position }, image)],
      ),
    );
  }
}

/*
 * Reads the images of the given End User messages. Each message must have
 * exactly the images its sealed entry describes, at positions 0, 1, 2 and so
 * on, each of the described type and length; anything else is tampering.
 */
export async function imagesOf(db: Queryable, scope: ConversationScope, conversationID: string, entries: StoredEntry[]): Promise<Map<number, StoredImage[]>> {
  const images = new Map<number, StoredImage[]>(entries.map((entry) => [entry.sequence, []]));
  if (entries.length === 0) {
    return images;
  }
  const { rows } = await db.query<ImageRow>(
    `SELECT i.sequence, i.position, i.content
       FROM conversation_images i JOIN conversations c ON ${joinImages}
      WHERE ${joinedInScope} AND i.sequence = ANY($5::int[])
      ORDER BY i.sequence, i.position`,
    [...scopeParameters(scope), conversationID, entries.map((entry) => entry.sequence)],
  );
  for (const row of rows) {
    const found = images.get(row.sequence) ?? [];
    if (row.position !== found.length) {
      throw new StoredDataIntegrityError();
    }
    found.push(openImage({ ...scope, conversationID, sequence: row.sequence, position: row.position }, row.content));
  }
  for (const entry of entries) {
    const descriptions = describedImages(entry.content);
    const found = images.get(entry.sequence) ?? [];
    if (found.length !== descriptions.length || found.some((image, position) => !matches(image, descriptions[position]))) {
      throw new StoredDataIntegrityError();
    }
  }
  return images;
}

/*
 * Reads one image of one of the End User's Conversations, from one snapshot.
 * Answers undefined when the Conversation is not theirs or its entry
 * describes no image at that position; a described image that is missing or
 * does not match its description is tampering.
 */
export async function readImage(pool: pg.Pool, scope: ConversationScope, conversationID: string, sequence: number, position: number): Promise<StoredImage | undefined> {
  return inTransaction(pool, async (client) => {
    await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const entries = await client.query<{ content: Buffer }>(
      `SELECT e.content FROM conversation_entries e JOIN conversations c ON ${joinEntries} WHERE ${joinedInScope} AND e.sequence = $5`,
      [...scopeParameters(scope), conversationID, sequence],
    );
    const [entry] = entries.rows;
    if (!entry) {
      return undefined;
    }
    const description = describedImages(openEntry({ ...scope, conversationID, sequence }, entry.content).content)[position];
    if (!description) {
      return undefined;
    }
    const stored = await client.query<{ content: Buffer }>(
      `SELECT i.content FROM conversation_images i JOIN conversations c ON ${joinImages} WHERE ${joinedInScope} AND i.sequence = $5 AND i.position = $6`,
      [...scopeParameters(scope), conversationID, sequence, position],
    );
    const [row] = stored.rows;
    if (!row) {
      throw new StoredDataIntegrityError();
    }
    const image = openImage({ ...scope, conversationID, sequence, position }, row.content);
    if (!matches(image, description)) {
      throw new StoredDataIntegrityError();
    }
    return image;
  });
}
