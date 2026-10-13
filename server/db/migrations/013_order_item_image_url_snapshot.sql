ALTER TABLE order_items
ADD COLUMN image_url text;

ALTER TABLE order_items
ADD CONSTRAINT order_items_image_url_check CHECK (
  image_url IS NULL OR (
    image_url = btrim(image_url)
    AND char_length(image_url) BETWEEN 1 AND 2048
    AND image_url !~ '[[:cntrl:]]'
  )
);
