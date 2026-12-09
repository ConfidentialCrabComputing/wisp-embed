CREATE TABLE conversation_documents (
  conversation_key bigint NOT NULL,
  document_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('processing', 'ready', 'sent')),
  content bytea,
  sequence integer,
  position integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_key, document_id),
  UNIQUE (conversation_key, sequence, position),
  CHECK ((state = 'processing') = (content IS NULL)),
  CHECK ((state = 'sent') = (sequence IS NOT NULL AND position IS NOT NULL)),
  FOREIGN KEY (conversation_key, sequence) REFERENCES conversation_entries (conversation_key, sequence) ON DELETE CASCADE,
  FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations (conversation_key, organization_id) ON DELETE CASCADE
);

CREATE INDEX conversation_documents_unsent ON conversation_documents (created_at) WHERE state <> 'sent';

ALTER TABLE conversations ADD COLUMN opened_by_upload boolean NOT NULL DEFAULT false;

CREATE INDEX conversations_opened_by_upload ON conversations (created_at) WHERE opened_by_upload AND last_message_at IS NULL;
