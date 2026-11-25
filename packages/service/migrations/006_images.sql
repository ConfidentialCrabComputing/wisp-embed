CREATE TABLE conversation_images (
  conversation_id uuid NOT NULL,
  sequence integer NOT NULL,
  position integer NOT NULL,
  organization_id uuid NOT NULL,
  content bytea NOT NULL,
  PRIMARY KEY (conversation_id, sequence, position),
  FOREIGN KEY (conversation_id, sequence) REFERENCES conversation_entries (conversation_id, sequence) ON DELETE CASCADE,
  FOREIGN KEY (conversation_id, organization_id) REFERENCES conversations (conversation_id, organization_id) ON DELETE CASCADE
);
