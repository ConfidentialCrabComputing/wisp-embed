CREATE TABLE usage_records (
  turn_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('turn', 'title')),
  attempt smallint NOT NULL CHECK (attempt >= 0),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL,
  end_user_hash bytea NOT NULL CHECK (octet_length(end_user_hash) = 32),
  model_id text NOT NULL,
  input_tokens integer NOT NULL CHECK (input_tokens >= 0),
  cached_input_tokens integer NOT NULL CHECK (cached_input_tokens >= 0),
  output_tokens integer NOT NULL CHECK (output_tokens >= 0),
  estimated boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (turn_id, kind, attempt),
  CHECK (cached_input_tokens <= input_tokens)
);

CREATE INDEX usage_records_organization ON usage_records (organization_id, created_at);

CREATE INDEX usage_records_end_user ON usage_records (organization_id, assistant_id, end_user_hash, created_at);

CREATE TABLE usage_holds (
  turn_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL,
  end_user_hash bytea NOT NULL CHECK (octet_length(end_user_hash) = 32),
  tokens integer NOT NULL CHECK (tokens >= 0),
  expires_at timestamptz NOT NULL
);

CREATE INDEX usage_holds_organization ON usage_holds (organization_id, expires_at);
