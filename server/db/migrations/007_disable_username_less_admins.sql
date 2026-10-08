UPDATE admins
SET is_enabled = false
WHERE username IS NULL
  AND is_enabled = true;

ALTER TABLE admins
VALIDATE CONSTRAINT admins_enabled_username_check;
