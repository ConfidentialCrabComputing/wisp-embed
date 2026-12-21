CREATE TABLE attachment_usage (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL REFERENCES assistants ON DELETE CASCADE,
  day date NOT NULL,
  bytes bigint NOT NULL CHECK (bytes >= 0),
  PRIMARY KEY (assistant_id, day)
);

CREATE INDEX attachment_usage_organization ON attachment_usage (organization_id, day);

CREATE INDEX attachment_usage_day ON attachment_usage (day);
