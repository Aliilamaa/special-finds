-- WP1: which deployment a database belongs to. Only the staging bootstrap script writes the one row
-- (server/scripts/bootstrap-environment.js); every pooled connection reads it (server/db/safety.js).
-- No row is inserted here: an unmarked database stays unmarked.
CREATE TABLE deployment_environment (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  environment text NOT NULL CHECK (environment IN ('production', 'staging', 'development', 'test')),
  bootstrap_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
