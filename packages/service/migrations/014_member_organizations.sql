ALTER TABLE organizations ADD COLUMN clerk_organization_id text UNIQUE;
ALTER TABLE organizations ADD COLUMN clerk_binding bytea;

ALTER TABLE organizations ADD CONSTRAINT organizations_clerk_binding CHECK (
  (clerk_organization_id IS NULL AND clerk_binding IS NULL)
  OR (clerk_organization_id ~ '^org_[A-Za-z0-9]+$' AND clerk_binding IS NOT NULL)
);
