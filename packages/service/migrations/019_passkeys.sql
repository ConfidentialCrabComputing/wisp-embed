CREATE TABLE organization_passkeys (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  credential_id bytea NOT NULL CHECK (octet_length(credential_id) BETWEEN 16 AND 1023),
  public_key bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 32 AND 256),
  binding bytea NOT NULL CHECK (octet_length(binding) = 32),
  name bytea NOT NULL,
  transports text[] NOT NULL,
  backup_eligible boolean NOT NULL,
  backed_up boolean NOT NULL,
  counter bigint NOT NULL CHECK (counter >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  PRIMARY KEY (organization_id, credential_id)
);

CREATE UNIQUE INDEX organization_passkeys_credential_id ON organization_passkeys (credential_id);
