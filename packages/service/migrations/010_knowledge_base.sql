ALTER TABLE assistants ADD COLUMN knowledge_revision bigint NOT NULL DEFAULT 0 CHECK (knowledge_revision >= 0);

CREATE TABLE knowledge_files (
  organization_id uuid NOT NULL,
  assistant_id uuid NOT NULL REFERENCES assistants ON DELETE CASCADE,
  file_id uuid NOT NULL,
  upload_id uuid NOT NULL,
  metadata bytea NOT NULL,
  content bytea NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size >= 0),
  state text NOT NULL CHECK (state IN ('indexing', 'indexed', 'failed')),
  passage_count integer NOT NULL DEFAULT 0 CHECK (passage_count >= 0),
  passages bytea,
  vectors bytea,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, assistant_id, file_id),
  CHECK ((state = 'indexed') = (passages IS NOT NULL AND vectors IS NOT NULL)),
  CHECK (state = 'indexed' OR passage_count = 0)
);

CREATE INDEX knowledge_files_listing ON knowledge_files (organization_id, assistant_id, created_at DESC, file_id DESC);

CREATE INDEX knowledge_files_unfinished ON knowledge_files (created_at, organization_id, assistant_id, file_id) WHERE state = 'indexing';
