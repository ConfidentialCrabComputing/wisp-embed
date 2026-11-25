DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM organizations) THEN
    RAISE EXCEPTION 'Encryption at rest cannot convert stored plaintext: recreate this database before migrating';
  END IF;
END $$;

ALTER TABLE organizations DROP COLUMN name, ADD COLUMN name bytea NOT NULL;

ALTER TABLE api_keys DROP COLUMN name, ADD COLUMN name bytea NOT NULL;

ALTER TABLE assistants DROP COLUMN document, DROP COLUMN model_withdrawal, ADD COLUMN document bytea NOT NULL;

DROP INDEX conversations_history;

ALTER TABLE conversations
  DROP COLUMN end_user_id,
  DROP COLUMN title_state,
  ALTER COLUMN title SET NOT NULL,
  ADD COLUMN end_user_hash bytea NOT NULL CHECK (octet_length(end_user_hash) = 32);

CREATE INDEX conversations_history ON conversations (organization_id, assistant_id, end_user_hash, last_message_at DESC, conversation_id DESC);

ALTER TABLE conversation_entries DROP COLUMN turn_id, DROP COLUMN kind;
