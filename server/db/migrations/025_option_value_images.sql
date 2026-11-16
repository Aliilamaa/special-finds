ALTER TABLE product_option_values
  ADD COLUMN media_id bigint REFERENCES product_media(id) ON DELETE SET NULL;

CREATE INDEX product_option_values_media_idx
  ON product_option_values (media_id) WHERE media_id IS NOT NULL;
