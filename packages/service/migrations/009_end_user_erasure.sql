CREATE INDEX conversations_end_user_activity ON conversations (organization_id, assistant_id, end_user_hash, (coalesce(last_message_at, created_at)) DESC, conversation_id DESC);
