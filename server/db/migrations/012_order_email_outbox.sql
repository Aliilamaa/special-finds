CREATE TABLE email_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  order_reference text NOT NULL,
  message_type text NOT NULL,
  recipient_email text NOT NULL,
  template_version text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  attempt_count smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  claim_token uuid,
  lease_expires_at timestamptz,
  sent_at timestamptz,
  provider_message_id text,
  last_error_code text,
  last_error_retryable boolean,
  last_error_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT email_outbox_order_message_unique UNIQUE (order_id, message_type, template_version),
  CONSTRAINT email_outbox_message_type_check CHECK (
    message_type IN ('customer_order_acknowledgment', 'admin_new_order')
  ),
  CONSTRAINT email_outbox_template_check CHECK ((
    (message_type = 'customer_order_acknowledgment' AND template_version = 'customer-order-ack:v1')
    OR (message_type = 'admin_new_order' AND template_version = 'admin-new-order:v1')
  ) IS TRUE),
  CONSTRAINT email_outbox_recipient_check CHECK (
    recipient_email = btrim(recipient_email) AND char_length(recipient_email) BETWEEN 1 AND 254
  ),
  CONSTRAINT email_outbox_reference_check CHECK (order_reference ~ '^SF-[A-HJ-NP-Z2-9]{6}$'),
  CONSTRAINT email_outbox_key_check CHECK (
    idempotency_key = btrim(idempotency_key) AND char_length(idempotency_key) BETWEEN 1 AND 160
  ),
  CONSTRAINT email_outbox_status_check CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  CONSTRAINT email_outbox_attempt_check CHECK (attempt_count >= 0),
  CONSTRAINT email_outbox_claim_check CHECK ((
    (status = 'processing' AND claim_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'processing' AND claim_token IS NULL AND lease_expires_at IS NULL)
  ) IS TRUE),
  CONSTRAINT email_outbox_sent_check CHECK ((status = 'sent') = (sent_at IS NOT NULL)),
  CONSTRAINT email_outbox_provider_id_check CHECK (
    provider_message_id IS NULL OR char_length(provider_message_id) BETWEEN 1 AND 255
  ),
  CONSTRAINT email_outbox_error_code_check CHECK (
    last_error_code IS NULL OR last_error_code ~ '^[a-z0-9_]{1,64}$'
  )
);

CREATE INDEX email_outbox_due_idx
ON email_outbox (status, next_attempt_at, lease_expires_at, id)
WHERE status IN ('pending', 'processing');

CREATE INDEX email_outbox_order_id_idx ON email_outbox (order_id);

CREATE FUNCTION protect_email_outbox_identity()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    OLD.order_id, OLD.order_reference, OLD.message_type, OLD.recipient_email,
    OLD.template_version, OLD.idempotency_key, OLD.created_at
  ) IS DISTINCT FROM ROW(
    NEW.order_id, NEW.order_reference, NEW.message_type, NEW.recipient_email,
    NEW.template_version, NEW.idempotency_key, NEW.created_at
  ) THEN
    RAISE EXCEPTION 'Email outbox identity fields are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER email_outbox_protect_identity
BEFORE UPDATE ON email_outbox
FOR EACH ROW EXECUTE FUNCTION protect_email_outbox_identity();

CREATE TRIGGER email_outbox_set_updated_at
BEFORE UPDATE ON email_outbox
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
