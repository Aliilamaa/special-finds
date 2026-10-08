CREATE SEQUENCE order_number_seq AS integer START WITH 1;

CREATE TABLE orders (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  number integer NOT NULL DEFAULT nextval('order_number_seq') UNIQUE,
  tracking_id text NOT NULL UNIQUE,
  checkout_key uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending_confirmation',
  payment_status text NOT NULL DEFAULT 'unpaid',
  payment_method text NOT NULL DEFAULT 'cod',
  customer_name text NOT NULL,
  customer_email text NOT NULL,
  customer_phone text NOT NULL,
  delivery_zone text NOT NULL,
  delivery_area text NOT NULL,
  delivery_address text NOT NULL,
  delivery_building text,
  delivery_notes text,
  subtotal_cents integer NOT NULL,
  delivery_fee_cents integer NOT NULL,
  total_cents integer NOT NULL,
  placed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_tracking_id_check CHECK (tracking_id ~ '^SF-[A-HJ-NP-Z2-9]{6}$'),
  CONSTRAINT orders_status_check CHECK (
    status IN ('pending_confirmation', 'confirmed', 'out_for_delivery', 'delivery_failed', 'cancelled')
  ),
  CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('unpaid', 'paid')),
  CONSTRAINT orders_payment_method_check CHECK (payment_method IN ('cod', 'whish')),
  CONSTRAINT orders_customer_name_check CHECK (
    customer_name = btrim(customer_name) AND char_length(customer_name) BETWEEN 1 AND 120
  ),
  CONSTRAINT orders_customer_email_check CHECK (
    customer_email = btrim(customer_email) AND char_length(customer_email) BETWEEN 1 AND 254
  ),
  CONSTRAINT orders_customer_phone_check CHECK (
    customer_phone ~ '^\+961([1-9][0-9]{6}|[78][0-9]{7})$'
  ),
  CONSTRAINT orders_delivery_zone_check CHECK (delivery_zone IN ('inside_beirut', 'outside_beirut')),
  CONSTRAINT orders_delivery_area_check CHECK (
    delivery_area = btrim(delivery_area) AND char_length(delivery_area) BETWEEN 1 AND 80
  ),
  CONSTRAINT orders_delivery_address_check CHECK (
    delivery_address = btrim(delivery_address) AND char_length(delivery_address) BETWEEN 1 AND 200
  ),
  CONSTRAINT orders_delivery_building_check CHECK (
    delivery_building IS NULL OR (delivery_building = btrim(delivery_building) AND char_length(delivery_building) BETWEEN 1 AND 120)
  ),
  CONSTRAINT orders_delivery_notes_check CHECK (
    delivery_notes IS NULL OR char_length(delivery_notes) <= 500
  ),
  CONSTRAINT orders_subtotal_check CHECK (subtotal_cents > 0),
  CONSTRAINT orders_delivery_fee_check CHECK (delivery_fee_cents >= 0),
  CONSTRAINT orders_total_check CHECK (total_cents = subtotal_cents + delivery_fee_cents)
);

ALTER SEQUENCE order_number_seq OWNED BY orders.number;

CREATE INDEX orders_status_idx ON orders (status);
CREATE INDEX orders_payment_idx ON orders (payment_status, payment_method);
CREATE INDEX orders_placed_at_idx ON orders (placed_at DESC);

CREATE FUNCTION protect_order_snapshot()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF ROW(
    OLD.number,
    OLD.tracking_id,
    OLD.checkout_key,
    OLD.customer_name,
    OLD.customer_email,
    OLD.customer_phone,
    OLD.delivery_zone,
    OLD.delivery_area,
    OLD.delivery_address,
    OLD.delivery_building,
    OLD.delivery_notes,
    OLD.subtotal_cents,
    OLD.delivery_fee_cents,
    OLD.total_cents,
    OLD.placed_at,
    OLD.created_at
  ) IS DISTINCT FROM ROW(
    NEW.number,
    NEW.tracking_id,
    NEW.checkout_key,
    NEW.customer_name,
    NEW.customer_email,
    NEW.customer_phone,
    NEW.delivery_zone,
    NEW.delivery_area,
    NEW.delivery_address,
    NEW.delivery_building,
    NEW.delivery_notes,
    NEW.subtotal_cents,
    NEW.delivery_fee_cents,
    NEW.total_cents,
    NEW.placed_at,
    NEW.created_at
  ) THEN
    RAISE EXCEPTION 'Order snapshot fields are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER orders_protect_snapshot
BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION protect_order_snapshot();

CREATE TRIGGER orders_set_updated_at
BEFORE UPDATE ON orders
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE order_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  line_number smallint NOT NULL,
  product_id bigint NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
  variant_id bigint NOT NULL,
  product_name text NOT NULL,
  sku text NOT NULL,
  options jsonb NOT NULL DEFAULT '[]'::jsonb,
  image_file_id bigint REFERENCES media_files(id) ON DELETE RESTRICT,
  image_alt text,
  quantity integer NOT NULL,
  unit_price_cents integer NOT NULL,
  sale_price_cents integer,
  line_total_cents integer GENERATED ALWAYS AS (
    COALESCE(sale_price_cents, unit_price_cents) * quantity
  ) STORED,
  CONSTRAINT order_items_order_line_unique UNIQUE (order_id, line_number),
  CONSTRAINT order_items_variant_same_product_fk
    FOREIGN KEY (product_id, variant_id)
    REFERENCES product_variants(product_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT order_items_line_number_check CHECK (line_number >= 1),
  CONSTRAINT order_items_product_name_check CHECK (
    product_name = btrim(product_name) AND char_length(product_name) BETWEEN 1 AND 80
  ),
  CONSTRAINT order_items_sku_check CHECK (
    sku = btrim(sku) AND char_length(sku) BETWEEN 1 AND 32 AND sku ~ '^[A-Za-z0-9-]+$'
  ),
  CONSTRAINT order_items_options_check CHECK (jsonb_typeof(options) = 'array'),
  CONSTRAINT order_items_image_alt_check CHECK (image_alt IS NULL OR char_length(image_alt) <= 120),
  CONSTRAINT order_items_quantity_check CHECK (quantity >= 1),
  CONSTRAINT order_items_unit_price_check CHECK (unit_price_cents > 0),
  CONSTRAINT order_items_sale_price_check CHECK (sale_price_cents IS NULL OR sale_price_cents > 0),
  CONSTRAINT order_items_sale_below_price_check CHECK (
    sale_price_cents IS NULL OR sale_price_cents < unit_price_cents
  )
);

CREATE INDEX order_items_order_id_idx ON order_items (order_id);
CREATE INDEX order_items_variant_id_idx ON order_items (variant_id);
CREATE INDEX order_items_image_file_id_idx ON order_items (image_file_id) WHERE image_file_id IS NOT NULL;

CREATE TRIGGER order_items_immutable
BEFORE UPDATE OR DELETE ON order_items
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();

CREATE TABLE order_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  from_status text,
  to_status text NOT NULL,
  admin_id bigint REFERENCES admins(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_status_history_destination_unique UNIQUE (order_id, to_status),
  CONSTRAINT order_status_history_from_check CHECK (
    from_status IS NULL OR from_status IN ('pending_confirmation', 'confirmed', 'out_for_delivery', 'delivery_failed', 'cancelled')
  ),
  CONSTRAINT order_status_history_to_check CHECK (
    to_status IN ('pending_confirmation', 'confirmed', 'out_for_delivery', 'delivery_failed', 'cancelled')
  ),
  CONSTRAINT order_status_history_transition_check CHECK ((
    (from_status IS NULL AND to_status = 'pending_confirmation')
    OR (from_status = 'pending_confirmation' AND to_status IN ('confirmed', 'cancelled'))
    OR (from_status = 'confirmed' AND to_status = 'out_for_delivery')
    OR (from_status = 'out_for_delivery' AND to_status = 'delivery_failed')
  ) IS TRUE)
);

CREATE INDEX order_status_history_order_id_idx ON order_status_history (order_id, created_at);
CREATE INDEX order_status_history_admin_id_idx ON order_status_history (admin_id) WHERE admin_id IS NOT NULL;

CREATE TRIGGER order_status_history_immutable
BEFORE UPDATE OR DELETE ON order_status_history
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();

CREATE TABLE payment_transactions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  method text NOT NULL,
  amount_cents integer NOT NULL,
  reverses_id bigint UNIQUE REFERENCES payment_transactions(id) ON DELETE RESTRICT,
  whish_public_id text UNIQUE,
  admin_id bigint REFERENCES admins(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL,
  CONSTRAINT payment_transactions_kind_check CHECK (kind IN ('payment', 'reversal')),
  CONSTRAINT payment_transactions_method_check CHECK (method IN ('cod', 'whish')),
  CONSTRAINT payment_transactions_amount_check CHECK ((
    (kind = 'payment' AND amount_cents > 0 AND reverses_id IS NULL)
    OR (kind = 'reversal' AND amount_cents < 0 AND reverses_id IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT payment_transactions_reversal_method_check CHECK (kind <> 'reversal' OR method = 'cod'),
  CONSTRAINT payment_transactions_whish_check CHECK ((
    (method = 'whish' AND kind = 'payment' AND whish_public_id IS NOT NULL
      AND whish_public_id = btrim(whish_public_id) AND char_length(whish_public_id) BETWEEN 1 AND 64)
    OR (method = 'cod' AND whish_public_id IS NULL)
  ) IS TRUE)
);

CREATE UNIQUE INDEX payment_transactions_one_payment_per_order
ON payment_transactions (order_id) WHERE kind = 'payment';
CREATE INDEX payment_transactions_order_id_idx ON payment_transactions (order_id);
CREATE INDEX payment_transactions_occurred_at_idx ON payment_transactions (occurred_at DESC);
CREATE INDEX payment_transactions_admin_id_idx ON payment_transactions (admin_id) WHERE admin_id IS NOT NULL;

CREATE FUNCTION validate_payment_reversal()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  original payment_transactions%ROWTYPE;
BEGIN
  IF NEW.kind <> 'reversal' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO original
  FROM payment_transactions
  WHERE id = NEW.reverses_id;

  IF NOT FOUND
    OR original.kind <> 'payment'
    OR original.method <> 'cod'
    OR original.order_id <> NEW.order_id
    OR NEW.amount_cents <> -original.amount_cents
  THEN
    RAISE EXCEPTION 'A reversal must exactly reverse the same order''s COD payment' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_transactions_validate_reversal
BEFORE INSERT ON payment_transactions
FOR EACH ROW EXECUTE FUNCTION validate_payment_reversal();

CREATE TRIGGER payment_transactions_immutable
BEFORE UPDATE OR DELETE ON payment_transactions
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();

CREATE TABLE admin_notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id bigint NOT NULL UNIQUE REFERENCES orders(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX admin_notifications_unread_idx ON admin_notifications (read_at, created_at DESC);
