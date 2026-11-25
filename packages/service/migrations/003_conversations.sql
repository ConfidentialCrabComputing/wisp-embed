CREATE TABLE conversations (
  conversation_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants ON DELETE CASCADE,
  end_user_id text NOT NULL,
  title bytea,
  title_state text CHECK (title_state IN ('provisional', 'generated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz,
  turn_id uuid,
  turn_expires_at timestamptz,
  UNIQUE (conversation_id, organization_id)
);

CREATE INDEX conversations_history ON conversations (organization_id, assistant_id, end_user_id, last_message_at DESC, conversation_id DESC);

CREATE TABLE conversation_entries (
  conversation_id uuid NOT NULL,
  sequence integer NOT NULL,
  organization_id uuid NOT NULL,
  turn_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('endUserMessage', 'assistantMessage', 'turnFailed')),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (conversation_id, sequence),
  FOREIGN KEY (conversation_id, organization_id) REFERENCES conversations (conversation_id, organization_id) ON DELETE CASCADE
);
