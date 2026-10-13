CREATE TABLE admin_password_resets (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  admin_id bigint NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT admin_password_resets_expiry_check CHECK (expires_at > created_at),
  CONSTRAINT admin_password_resets_used_check CHECK (used_at IS NULL OR used_at >= created_at)
);

CREATE INDEX admin_password_resets_admin_id_idx ON admin_password_resets (admin_id);
CREATE INDEX admin_password_resets_expires_at_idx ON admin_password_resets (expires_at);
