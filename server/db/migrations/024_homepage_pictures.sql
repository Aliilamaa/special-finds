CREATE TABLE homepage_pictures (
  media_file_id bigint PRIMARY KEY REFERENCES media_files(id) ON DELETE RESTRICT,
  position integer NOT NULL UNIQUE CHECK (position >= 1),
  alt_text text NOT NULL CHECK (char_length(btrim(alt_text)) BETWEEN 1 AND 120),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX homepage_pictures_order_idx ON homepage_pictures (position, media_file_id);
