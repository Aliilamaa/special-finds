SET LOCAL lock_timeout = '5s';

CREATE TABLE product_save_operations (
  operation_key uuid PRIMARY KEY,
  admin_id bigint NOT NULL REFERENCES admins(id) ON DELETE RESTRICT,
  operation_type text NOT NULL,
  target_product_id bigint,
  expected_revision text,
  state text NOT NULL DEFAULT 'open',
  payload_sha256 char(64),
  result_product_id bigint REFERENCES products(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  completed_at timestamptz,
  CONSTRAINT product_save_operations_type_check CHECK (operation_type IN ('create', 'edit')),
  CONSTRAINT product_save_operations_target_check CHECK (
    (operation_type = 'create' AND target_product_id IS NULL AND expected_revision IS NULL)
    OR (operation_type = 'edit' AND target_product_id IS NOT NULL AND expected_revision IS NOT NULL)
  ),
  CONSTRAINT product_save_operations_state_check CHECK (state IN ('open', 'completed', 'expired')),
  CONSTRAINT product_save_operations_hash_check CHECK (
    payload_sha256 IS NULL OR payload_sha256 ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT product_save_operations_lifecycle_check CHECK (
    (state = 'open' AND payload_sha256 IS NULL AND result_product_id IS NULL AND completed_at IS NULL)
    OR (state = 'completed' AND payload_sha256 IS NOT NULL AND result_product_id IS NOT NULL AND completed_at IS NOT NULL)
    OR (state = 'expired' AND result_product_id IS NULL AND completed_at IS NULL)
  ),
  CONSTRAINT product_save_operations_expiry_check CHECK (
    ((state = 'completed' AND operation_type = 'create') = (expires_at IS NULL))
  )
);

CREATE INDEX product_save_operations_expiry_idx
  ON product_save_operations (expires_at, operation_key)
  WHERE state IN ('open', 'expired') OR (state = 'completed' AND operation_type = 'edit');
CREATE INDEX product_save_operations_owner_idx
  ON product_save_operations (admin_id, created_at DESC);

CREATE TABLE product_save_stage_media (
  operation_key uuid NOT NULL REFERENCES product_save_operations(operation_key) ON DELETE CASCADE,
  client_image_key uuid NOT NULL,
  quarantine_storage_key text NOT NULL UNIQUE,
  published_storage_key text UNIQUE,
  media_file_id bigint REFERENCES media_files(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'uploading',
  source_sha256 char(64) NOT NULL,
  content_type text NOT NULL,
  byte_size bigint NOT NULL,
  original_filename text NOT NULL,
  upload_fence uuid NOT NULL,
  upload_lease_until timestamptz NOT NULL,
  cleanup_fence uuid,
  cleanup_lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  staged_at timestamptz,
  attached_at timestamptz,
  PRIMARY KEY (operation_key, client_image_key),
  CONSTRAINT product_save_stage_media_state_check
    CHECK (state IN ('uploading', 'staged', 'promoting', 'attached', 'cleanup_pending')),
  CONSTRAINT product_save_stage_media_quarantine_key_check
    CHECK (quarantine_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  CONSTRAINT product_save_stage_media_published_key_check
    CHECK (published_storage_key IS NULL OR published_storage_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$'),
  CONSTRAINT product_save_stage_media_hash_check CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  CONSTRAINT product_save_stage_media_content_type_check
    CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  CONSTRAINT product_save_stage_media_size_check CHECK (byte_size > 0),
  CONSTRAINT product_save_stage_media_filename_check
    CHECK (original_filename = btrim(original_filename) AND char_length(original_filename) BETWEEN 1 AND 255),
  CONSTRAINT product_save_stage_media_lifecycle_check CHECK (
    (state = 'uploading' AND staged_at IS NULL AND attached_at IS NULL AND published_storage_key IS NULL AND media_file_id IS NULL)
    OR (state = 'staged' AND staged_at IS NOT NULL AND attached_at IS NULL AND published_storage_key IS NULL AND media_file_id IS NULL)
    OR (state = 'promoting' AND staged_at IS NOT NULL AND attached_at IS NULL AND published_storage_key IS NOT NULL AND media_file_id IS NULL)
    OR (state = 'attached' AND staged_at IS NOT NULL AND attached_at IS NOT NULL AND published_storage_key IS NOT NULL AND media_file_id IS NOT NULL)
    OR (state = 'cleanup_pending')
  )
);

CREATE INDEX product_save_stage_media_cleanup_idx
  ON product_save_stage_media (state, upload_lease_until, cleanup_lease_until, operation_key);
CREATE INDEX product_save_stage_media_file_idx
  ON product_save_stage_media (media_file_id) WHERE media_file_id IS NOT NULL;

CREATE TRIGGER product_save_stage_media_set_updated_at
BEFORE UPDATE ON product_save_stage_media
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
