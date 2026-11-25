ALTER TABLE usage_records DROP CONSTRAINT usage_records_kind_check;
ALTER TABLE usage_records ADD CONSTRAINT usage_records_kind_check CHECK (kind IN ('turn', 'title', 'dictation'));
ALTER TABLE usage_records ADD COLUMN seconds numeric(10, 3) CHECK (seconds >= 0);
ALTER TABLE usage_records ADD CONSTRAINT usage_records_dictation_shape CHECK (
  (kind = 'dictation') = (seconds IS NOT NULL)
  AND (kind <> 'dictation' OR (attempt = 0 AND input_tokens = 0 AND cached_input_tokens = 0 AND output_tokens = 0 AND NOT estimated))
);
