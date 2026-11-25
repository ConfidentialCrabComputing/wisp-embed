ALTER TABLE organizations ADD COLUMN enrollment_public_key bytea;
ALTER TABLE organizations ADD COLUMN enrollment_binding bytea;

ALTER TABLE organizations ADD CONSTRAINT organizations_enrollment_key CHECK (
  (enrollment_public_key IS NULL AND enrollment_binding IS NULL)
  OR (
    enrollment_public_key IS NOT NULL
    AND enrollment_binding IS NOT NULL
    AND octet_length(enrollment_public_key) = 32
    AND octet_length(enrollment_binding) = 32
  )
);

CREATE TABLE enrollment_requests (
  request_id bytea PRIMARY KEY CHECK (octet_length(request_id) = 32),
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX enrollment_requests_organization_created_at ON enrollment_requests (organization_id, created_at);
