-- WP3 (security sweep B5.1): the per-email order cap counts a mailbox once. Case, a +tag and (on Gmail) dots do not
-- make a new address: maya@, Maya+1@ and m.aya@gmail.com reach the same inbox, so they share one daily allowance.
-- The stored customer_email stays exactly as typed; this is only the cap's key.
CREATE FUNCTION order_contact_email(email text) RETURNS text
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$
    SELECT CASE WHEN domain IN ('gmail.com', 'googlemail.com') THEN replace(local, '.', '') || '@gmail.com' ELSE local || '@' || domain END
    FROM (SELECT split_part(regexp_replace(lower(email), '@[^@]*$', ''), '+', 1) AS local, substring(lower(email) FROM '@([^@]*)$') AS domain) AS parts
  $$;

DROP INDEX orders_customer_email_placed_idx;
CREATE INDEX orders_contact_email_placed_idx ON orders (order_contact_email(customer_email), placed_at);
