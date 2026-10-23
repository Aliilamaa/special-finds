-- WP3 (security sweep B5.1-B5.3; owner decisions 2026-10-22).

-- Checkout kill switch, read before any checkout work.
ALTER TABLE store_settings ADD COLUMN checkout_paused boolean NOT NULL DEFAULT false;

-- The per-email and per-phone order caps are cheap indexed counts over the last 24 hours.
CREATE INDEX orders_customer_email_placed_idx ON orders (customer_email, placed_at);
CREATE INDEX orders_customer_phone_placed_idx ON orders (customer_phone, placed_at);

-- Outbox: held (over the customer-email budget, or by the operator), expired (never sent once older than 24 hours,
-- the provider's idempotency window), cancelled (by the operator after review).
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_status_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_status_check CHECK (
  status IN ('pending', 'processing', 'sent', 'failed', 'held', 'expired', 'cancelled')
);

-- Customer emails v2 carry no customer-entered text (B5.2). v1 rows stay valid history.
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_template_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_template_check CHECK ((
  (message_type = 'customer_order_acknowledgment' AND template_version IN ('customer-order-ack:v1', 'customer-order-ack:v2'))
  OR (message_type = 'admin_new_order' AND template_version = 'admin-new-order:v1')
  OR (message_type = 'customer_order_cancelled' AND template_version IN ('customer-order-cancelled:v1', 'customer-order-cancelled:v2'))
) IS TRUE);

-- One message of each type per Order, whatever its template version.
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_order_message_unique;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_order_message_unique UNIQUE (order_id, message_type);

-- The 24-hour customer-email budget counts recent customer messages.
CREATE INDEX email_outbox_customer_created_idx ON email_outbox (created_at) WHERE message_type <> 'admin_new_order';
