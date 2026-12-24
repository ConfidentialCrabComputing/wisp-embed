CREATE TABLE back_office_keys (
  key_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants ON DELETE CASCADE,
  public_key bytea NOT NULL,
  binding bytea NOT NULL,
  name bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (organization_id, public_key)
);

CREATE INDEX back_office_keys_organization_id ON back_office_keys (organization_id, created_at);
