ALTER TABLE usage_records ADD COLUMN usage_group_hash bytea;

ALTER TABLE usage_records ADD CONSTRAINT usage_records_usage_group_hash_length CHECK (octet_length(usage_group_hash) = 32) NOT VALID;

CREATE INDEX usage_records_end_user_reports ON usage_records (organization_id, end_user_hash, created_at);

CREATE INDEX usage_records_usage_group ON usage_records (organization_id, usage_group_hash, created_at) WHERE usage_group_hash IS NOT NULL;
