ALTER TABLE organizations ADD COLUMN self_service boolean NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN passkey_owned boolean NOT NULL DEFAULT false;
ALTER TABLE organizations ADD COLUMN activated_by bytea CHECK (octet_length(activated_by) = 32);
ALTER TABLE organizations ADD COLUMN limit_requested_at timestamptz;

CREATE INDEX organizations_activated_by ON organizations (activated_by) WHERE activated_by IS NOT NULL;

CREATE TABLE house_styles (
  organization_id uuid PRIMARY KEY REFERENCES organizations ON DELETE CASCADE,
  document bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
