CREATE TABLE contextual_updates (
  conversation_id uuid NOT NULL,
  sequence integer NOT NULL,
  organization_id uuid NOT NULL,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, sequence),
  FOREIGN KEY (conversation_id, organization_id) REFERENCES conversations (conversation_id, organization_id) ON DELETE CASCADE
);

ALTER TABLE conversations ADD COLUMN history_start bytea;
