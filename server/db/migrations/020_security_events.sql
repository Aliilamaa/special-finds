-- Security sweep B6.4 (WP6, used from WP2 on): an append-only record of security-relevant events: Admin sign-ins,
-- resets, account and settings changes, rate-limit hits, operator order actions. It holds no secret, token, password,
-- email address, name or other customer data: only the event, its outcome, the Admin or Order it concerns, a coarse
-- client IP prefix and the request id. Event names are allowlisted in server/security/events.js.
CREATE TABLE security_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event text NOT NULL CHECK (event ~ '^[a-z][a-z_]{2,63}$'),
  outcome text NOT NULL CHECK (outcome IN ('success', 'failure', 'refused', 'info')),
  admin_id bigint REFERENCES admins(id) ON DELETE RESTRICT,
  order_id bigint REFERENCES orders(id) ON DELETE RESTRICT,
  ip_prefix text CHECK (ip_prefix IS NULL OR ip_prefix ~ '^[0-9a-f.:/]{3,64}$'),
  request_id uuid
);

CREATE INDEX security_events_event_time_idx ON security_events (event, occurred_at DESC);
CREATE INDEX security_events_time_idx ON security_events (occurred_at DESC);

CREATE TRIGGER security_events_append_only
BEFORE UPDATE OR DELETE ON security_events
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();
