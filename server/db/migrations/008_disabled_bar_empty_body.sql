ALTER TABLE content_versions
DROP CONSTRAINT content_versions_body_check;

ALTER TABLE content_versions
ADD CONSTRAINT content_versions_body_check CHECK (
  char_length(btrim(body)) > 0
  OR (section IN ('announcement_bar', 'text_bar') AND is_enabled = false AND body = '')
);
