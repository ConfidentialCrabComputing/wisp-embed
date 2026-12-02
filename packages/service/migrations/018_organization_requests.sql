DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM organizations WHERE enrollment_public_key IS NOT NULL
    GROUP BY enrollment_public_key HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration 018 found one enrollment public key on more than one Organization. Rotate the enrollment key of all but one of them, then run the migration.';
  END IF;
  IF EXISTS (SELECT 1 FROM organizations WHERE clerk_organization_id IS NOT NULL AND enrollment_public_key IS NULL) THEN
    RAISE EXCEPTION 'Migration 018 found an Organization linked to Clerk with no enrollment key. After the migration only its enrollment key can approve its Members. Give it an enrollment key, then run the migration.';
  END IF;
END $$;

CREATE UNIQUE INDEX organizations_enrollment_public_key ON organizations (enrollment_public_key) WHERE enrollment_public_key IS NOT NULL;

ALTER TABLE organizations ADD COLUMN approved_at timestamptz;
UPDATE organizations SET approved_at = created_at;
ALTER TABLE organizations ADD COLUMN init_key_id text;
CREATE INDEX organizations_pending_created_at ON organizations (created_at) WHERE approved_at IS NULL;

CREATE TABLE approved_members (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  member_hash bytea NOT NULL CHECK (octet_length(member_hash) = 32),
  member bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, member_hash)
);
