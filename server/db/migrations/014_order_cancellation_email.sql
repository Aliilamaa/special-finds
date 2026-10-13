-- The customer's Order cancellation email joins the transactional outbox.
ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_message_type_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_message_type_check CHECK (
  message_type IN ('customer_order_acknowledgment', 'admin_new_order', 'customer_order_cancelled')
);

ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_template_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_template_check CHECK ((
  (message_type = 'customer_order_acknowledgment' AND template_version = 'customer-order-ack:v1')
  OR (message_type = 'admin_new_order' AND template_version = 'admin-new-order:v1')
  OR (message_type = 'customer_order_cancelled' AND template_version = 'customer-order-cancelled:v1')
) IS TRUE);
