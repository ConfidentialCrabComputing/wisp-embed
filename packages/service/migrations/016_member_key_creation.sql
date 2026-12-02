ALTER TABLE organizations ADD COLUMN member_key_creation boolean NOT NULL DEFAULT false;
ALTER TABLE organizations ALTER COLUMN member_key_creation SET DEFAULT true;
ALTER TABLE api_keys ADD COLUMN created_by_member bytea;
