CREATE INDEX conversations_retention ON conversations (assistant_id, (coalesce(last_message_at, created_at)));
