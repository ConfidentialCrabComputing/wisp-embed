import { endUserInScope, endUserParameters } from "./conversations.js";
import type { Queryable } from "./database.js";
import type { ConversationScope } from "./entryCodec.js";

export interface ActivityPosition {
  activityAt: string;
  conversationID: string;
}

export interface EndUserConversation {
  conversationID: string;
  createdAt: string;
  lastMessageAt: string | null;
  messageCount: number;
}

export interface EndUserConversationPage {
  conversations: EndUserConversation[];
  next?: ActivityPosition;
}

interface ListedRow {
  conversation_id: string;
  created_at: Date;
  last_message_at: Date | null;
  position: string;
  message_count: number;
}

const activity = "coalesce(c.last_message_at, c.created_at)";

/*
 * Lists one End User's Conversations on an Assistant, newest activity first,
 * with IDs, dates and the number of stored entries only: nothing is opened,
 * so no title or content can leave. The position keeps the database's own
 * precision, so the keyset never skips or repeats a row.
 */
export async function listEndUserConversations(db: Queryable, scope: ConversationScope, after: ActivityPosition | undefined, limit: number): Promise<EndUserConversationPage> {
  const { rows } = await db.query<ListedRow>(
    `SELECT c.conversation_id, c.created_at, c.last_message_at, ${activity}::text AS position,
            (SELECT count(*) FROM conversation_entries e WHERE e.conversation_key = c.conversation_key)::int AS message_count
       FROM conversations c
      WHERE ${endUserInScope} AND ($4::timestamptz IS NULL OR (${activity}, c.conversation_id) < ($4::timestamptz, $5::uuid))
      ORDER BY ${activity} DESC, c.conversation_id DESC LIMIT $6`,
    [...endUserParameters(scope), after?.activityAt ?? null, after?.conversationID ?? null, limit + 1],
  );
  const page = rows.slice(0, limit);
  const conversations = page.map((row) => ({
    conversationID: row.conversation_id,
    createdAt: row.created_at.toISOString(),
    lastMessageAt: row.last_message_at?.toISOString() ?? null,
    messageCount: row.message_count,
  }));
  const last = page.at(-1);
  if (rows.length <= limit || !last) {
    return { conversations };
  }
  return { conversations, next: { activityAt: last.position, conversationID: last.conversation_id } };
}

export async function deleteEndUserConversations(db: Queryable, scope: ConversationScope, conversationIDs: string[] | undefined): Promise<number> {
  const { rowCount } = await db.query(`DELETE FROM conversations WHERE ${endUserInScope} AND ($4::uuid[] IS NULL OR conversation_id = ANY($4::uuid[]))`, [...endUserParameters(scope), conversationIDs ?? null]);
  return rowCount ?? 0;
}
