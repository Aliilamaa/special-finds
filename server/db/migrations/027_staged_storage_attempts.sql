SET LOCAL lock_timeout = '5s';

ALTER TABLE product_save_operations
  ADD COLUMN result_deleted_at timestamptz;

ALTER TABLE product_save_operations
  DROP CONSTRAINT product_save_operations_result_product_id_fkey,
  ADD CONSTRAINT product_save_operations_result_product_id_fkey
    FOREIGN KEY (result_product_id) REFERENCES products(id) ON DELETE SET NULL,
  DROP CONSTRAINT product_save_operations_lifecycle_check,
  ADD CONSTRAINT product_save_operations_lifecycle_check CHECK (
    (state = 'open' AND payload_sha256 IS NULL AND result_product_id IS NULL AND completed_at IS NULL AND result_deleted_at IS NULL)
    OR (state = 'completed' AND payload_sha256 IS NOT NULL AND completed_at IS NOT NULL
        AND ((result_product_id IS NULL) = (result_deleted_at IS NOT NULL)))
    OR (state = 'expired' AND result_product_id IS NULL AND completed_at IS NULL AND result_deleted_at IS NULL)
  ),
  DROP CONSTRAINT product_save_operations_expiry_check,
  ADD CONSTRAINT product_save_operations_expiry_check CHECK (
    (state = 'completed' AND operation_type = 'create' AND result_deleted_at IS NULL AND expires_at IS NULL)
    OR (state = 'completed' AND operation_type = 'create' AND result_deleted_at IS NOT NULL AND expires_at IS NOT NULL)
    OR (state = 'completed' AND operation_type = 'edit' AND expires_at IS NOT NULL)
    OR (state <> 'completed' AND expires_at IS NOT NULL)
  );

CREATE FUNCTION mark_product_save_result_deleted()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.result_product_id IS NOT NULL AND NEW.result_product_id IS NULL AND OLD.state = 'completed' THEN
    NEW.result_deleted_at = clock_timestamp();
    IF NEW.operation_type = 'create' THEN
      NEW.expires_at = clock_timestamp() + interval '30 days';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER product_save_operations_mark_result_deleted
BEFORE UPDATE OF result_product_id ON product_save_operations
FOR EACH ROW EXECUTE FUNCTION mark_product_save_result_deleted();

DROP INDEX product_save_operations_expiry_idx;
CREATE INDEX product_save_operations_expiry_idx
  ON product_save_operations (expires_at, operation_key)
  WHERE expires_at IS NOT NULL;

CREATE TABLE product_save_storage_attempts (
  attempt_key uuid PRIMARY KEY,
  operation_key uuid NOT NULL,
  client_image_key uuid NOT NULL,
  purpose text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'writing',
  fence_token uuid NOT NULL,
  lease_until timestamptz NOT NULL,
  cleanup_fence uuid,
  cleanup_lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  stored_at timestamptz,
  attached_at timestamptz,
  CONSTRAINT product_save_storage_attempts_stage_fk
    FOREIGN KEY (operation_key, client_image_key)
    REFERENCES product_save_stage_media(operation_key, client_image_key) ON DELETE RESTRICT,
  CONSTRAINT product_save_storage_attempts_purpose_check
    CHECK (purpose IN ('quarantine_upload', 'public_promotion')),
  CONSTRAINT product_save_storage_attempts_key_check
    CHECK (storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  CONSTRAINT product_save_storage_attempts_state_check
    CHECK (state IN ('writing', 'stored', 'cleanup_pending', 'attached')),
  CONSTRAINT product_save_storage_attempts_lifecycle_check CHECK (
    (state = 'writing' AND stored_at IS NULL AND attached_at IS NULL)
    OR (state = 'stored' AND stored_at IS NOT NULL AND attached_at IS NULL)
    OR (state = 'attached' AND purpose = 'public_promotion' AND stored_at IS NOT NULL AND attached_at IS NOT NULL)
    OR state = 'cleanup_pending'
  )
);

CREATE INDEX product_save_storage_attempts_lease_idx
  ON product_save_storage_attempts (state, lease_until, cleanup_lease_until, attempt_key);
CREATE INDEX product_save_storage_attempts_stage_idx
  ON product_save_storage_attempts (operation_key, client_image_key, purpose);

CREATE TRIGGER product_save_storage_attempts_set_updated_at
BEFORE UPDATE ON product_save_storage_attempts
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
