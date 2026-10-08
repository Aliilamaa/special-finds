ALTER TABLE admins
ADD COLUMN username text;

ALTER TABLE admins
ADD CONSTRAINT admins_username_format_check CHECK (
  username IS NULL
  OR (
    username = btrim(username)
    AND char_length(username) BETWEEN 3 AND 32
    AND username ~ '^[A-Za-z0-9_-]+$'
  )
);

CREATE UNIQUE INDEX admins_username_unique
ON admins (lower(username))
WHERE username IS NOT NULL;

-- Existing rows are preserved for a private CLI backfill. PostgreSQL enforces
-- this rule for new and subsequently updated enabled Admins.
ALTER TABLE admins
ADD CONSTRAINT admins_enabled_username_check CHECK (
  NOT is_enabled OR username IS NOT NULL
) NOT VALID;
