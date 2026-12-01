ALTER TABLE organizations ADD COLUMN member_key_creation boolean NOT NULL DEFAULT true;
ALTER TABLE api_keys ADD COLUMN created_by_member bytea;
