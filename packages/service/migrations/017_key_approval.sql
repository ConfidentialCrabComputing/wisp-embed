DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM organizations o
    WHERE EXISTS (SELECT 1 FROM api_keys k WHERE k.organization_id = o.organization_id AND k.created_by_member IS NOT NULL AND k.assistant_ids IS NULL)
      AND NOT EXISTS (SELECT 1 FROM api_keys k WHERE k.organization_id = o.organization_id AND k.created_by_member IS NULL AND k.assistant_ids IS NULL)
  ) THEN
    RAISE EXCEPTION 'Migration 017 would leave an Organization with no full-access key from its backend. Enroll that backend again, then run the migration.';
  END IF;
END $$;

DELETE FROM api_keys WHERE created_by_member IS NOT NULL;
ALTER TABLE organizations DROP COLUMN member_key_creation;

ALTER TABLE organizations ADD COLUMN recovery_public_key bytea;
ALTER TABLE organizations ADD COLUMN recovery_binding bytea;
ALTER TABLE organizations ADD CONSTRAINT organizations_recovery_key CHECK (
  (recovery_public_key IS NULL AND recovery_binding IS NULL)
  OR (
    recovery_public_key IS NOT NULL
    AND recovery_binding IS NOT NULL
    AND octet_length(recovery_public_key) = 32
    AND octet_length(recovery_binding) = 32
  )
);

ALTER TABLE api_keys ALTER COLUMN verifier DROP NOT NULL;
ALTER TABLE api_keys ADD COLUMN pending_until timestamptz;
ALTER TABLE api_keys ADD CONSTRAINT api_keys_pending_has_no_verifier CHECK ((pending_until IS NULL) = (verifier IS NOT NULL));
CREATE INDEX api_keys_pending_until ON api_keys (pending_until) WHERE pending_until IS NOT NULL;
