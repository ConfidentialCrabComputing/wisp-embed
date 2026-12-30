ALTER TABLE conversations ADD COLUMN browser_key_digest bytea CHECK (octet_length(browser_key_digest) = 32);
ALTER TABLE conversations ADD COLUMN holder_hash bytea GENERATED ALWAYS AS (
  CASE WHEN browser_key_digest IS NULL THEN end_user_hash
  ELSE sha256('wisp-embed/conversation-holder/v1'::bytea || end_user_hash || browser_key_digest) END
) STORED;
CREATE INDEX conversations_holder_history ON conversations (organization_id, assistant_id, holder_hash, last_message_at DESC, conversation_id DESC);
CREATE INDEX conversations_holder_lookup ON conversations (organization_id, assistant_id, holder_hash, conversation_id);
