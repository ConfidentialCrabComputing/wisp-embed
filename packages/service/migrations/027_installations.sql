CREATE TABLE appearances (
  assistant_id uuid PRIMARY KEY REFERENCES assistants ON DELETE CASCADE,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  document bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX appearances_organization_id ON appearances (organization_id);

CREATE TABLE installations (
  installation_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants ON DELETE CASCADE,
  panel_origin text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  site_origin bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX installations_organization_id ON installations (organization_id, created_at);
