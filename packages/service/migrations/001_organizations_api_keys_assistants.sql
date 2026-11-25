CREATE TABLE organizations (
  organization_id uuid PRIMARY KEY,
  name text NOT NULL,
  monthly_token_limit bigint NOT NULL CHECK (monthly_token_limit >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  key_id text PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  name text NOT NULL,
  assistant_ids uuid[],
  verifier bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX api_keys_organization_id ON api_keys (organization_id);

CREATE TABLE assistants (
  assistant_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  document jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX assistants_organization_id ON assistants (organization_id, created_at);
