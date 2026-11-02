SET LOCAL lock_timeout = '5s';

ALTER TABLE products
  ADD COLUMN creation_key uuid,
  ADD COLUMN creation_payload_hash text,
  ADD CONSTRAINT products_creation_idempotency_pair_check CHECK (
    (creation_key IS NULL AND creation_payload_hash IS NULL)
    OR (
      creation_key IS NOT NULL
      AND creation_payload_hash IS NOT NULL
      AND creation_payload_hash ~ '^[0-9a-f]{64}$'
    )
  ),
  ADD CONSTRAINT products_creation_key_unique UNIQUE (creation_key);
