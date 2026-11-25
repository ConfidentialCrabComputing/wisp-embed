ALTER TABLE conversations ADD COLUMN conversation_key bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE conversations ADD CONSTRAINT conversations_scoped_id UNIQUE (organization_id, assistant_id, end_user_hash, conversation_id);
ALTER TABLE conversations ADD CONSTRAINT conversations_key_organization UNIQUE (conversation_key, organization_id);

ALTER TABLE conversation_images DROP CONSTRAINT conversation_images_conversation_id_sequence_fkey, DROP CONSTRAINT conversation_images_conversation_id_organization_id_fkey;
ALTER TABLE conversation_entries DROP CONSTRAINT conversation_entries_conversation_id_organization_id_fkey;
ALTER TABLE contextual_updates DROP CONSTRAINT contextual_updates_conversation_id_organization_id_fkey;

ALTER TABLE conversations DROP CONSTRAINT conversations_pkey, DROP CONSTRAINT conversations_conversation_id_organization_id_key, ADD PRIMARY KEY (conversation_key);
ALTER TABLE conversations ALTER COLUMN conversation_id SET NOT NULL;

ALTER TABLE conversation_entries ADD COLUMN conversation_key bigint;
UPDATE conversation_entries e SET conversation_key = c.conversation_key FROM conversations c WHERE c.conversation_id = e.conversation_id AND c.organization_id = e.organization_id;
ALTER TABLE contextual_updates ADD COLUMN conversation_key bigint;
UPDATE contextual_updates u SET conversation_key = c.conversation_key FROM conversations c WHERE c.conversation_id = u.conversation_id AND c.organization_id = u.organization_id;
ALTER TABLE conversation_images ADD COLUMN conversation_key bigint;
UPDATE conversation_images i SET conversation_key = c.conversation_key FROM conversations c WHERE c.conversation_id = i.conversation_id AND c.organization_id = i.organization_id;

ALTER TABLE conversation_images DROP CONSTRAINT conversation_images_pkey;
ALTER TABLE conversation_entries DROP CONSTRAINT conversation_entries_pkey;
ALTER TABLE contextual_updates DROP CONSTRAINT contextual_updates_pkey;

ALTER TABLE conversation_entries
  ALTER COLUMN conversation_key SET NOT NULL,
  DROP COLUMN conversation_id,
  ADD PRIMARY KEY (conversation_key, sequence),
  ADD FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations (conversation_key, organization_id) ON DELETE CASCADE;

ALTER TABLE contextual_updates
  ALTER COLUMN conversation_key SET NOT NULL,
  DROP COLUMN conversation_id,
  ADD PRIMARY KEY (conversation_key, sequence),
  ADD FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations (conversation_key, organization_id) ON DELETE CASCADE;

ALTER TABLE conversation_images
  ALTER COLUMN conversation_key SET NOT NULL,
  DROP COLUMN conversation_id,
  ADD PRIMARY KEY (conversation_key, sequence, position),
  ADD FOREIGN KEY (conversation_key, sequence) REFERENCES conversation_entries (conversation_key, sequence) ON DELETE CASCADE,
  ADD FOREIGN KEY (conversation_key, organization_id) REFERENCES conversations (conversation_key, organization_id) ON DELETE CASCADE;
