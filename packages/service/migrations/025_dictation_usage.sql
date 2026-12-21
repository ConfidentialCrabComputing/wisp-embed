CREATE TABLE dictation_usage (
  organization_id uuid NOT NULL REFERENCES organizations ON DELETE CASCADE,
  assistant_id uuid NOT NULL,
  day date NOT NULL,
  operation_id uuid NOT NULL,
  seconds integer NOT NULL CHECK (seconds >= 0),
  PRIMARY KEY (operation_id, day)
);

CREATE INDEX dictation_usage_assistant ON dictation_usage (assistant_id, day);

CREATE INDEX dictation_usage_organization ON dictation_usage (organization_id, day);

CREATE INDEX dictation_usage_day ON dictation_usage (day);
