ALTER TABLE organizations
  ADD COLUMN usage_group_monthly_token_limit bigint CHECK (usage_group_monthly_token_limit BETWEEN 0 AND 1000000000000),
  ADD COLUMN usage_group_required boolean NOT NULL DEFAULT false;

CREATE TABLE usage_group_limits (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  usage_group_hash bytea NOT NULL CHECK (octet_length(usage_group_hash) = 32),
  monthly_token_limit bigint NOT NULL CHECK (monthly_token_limit BETWEEN 0 AND 1000000000000),
  PRIMARY KEY (organization_id, usage_group_hash)
);

ALTER TABLE usage_holds ADD COLUMN usage_group_hash bytea CHECK (octet_length(usage_group_hash) = 32);
