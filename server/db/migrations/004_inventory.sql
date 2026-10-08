CREATE TABLE stock_movements (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  variant_id bigint NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity_change integer NOT NULL,
  stock_after integer NOT NULL,
  reason text NOT NULL,
  source text NOT NULL,
  note text,
  order_id bigint REFERENCES orders(id) ON DELETE RESTRICT,
  admin_id bigint REFERENCES admins(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_movements_quantity_check CHECK (quantity_change <> 0),
  CONSTRAINT stock_movements_stock_after_check CHECK (stock_after >= 0),
  CONSTRAINT stock_movements_reason_check CHECK (
    reason IN ('received', 'damaged', 'lost', 'correction', 'other', 'order_dispatch', 'delivery_failed_return')
  ),
  CONSTRAINT stock_movements_source_check CHECK (source IN ('inventory', 'product_editor', 'order')),
  CONSTRAINT stock_movements_note_check CHECK (note IS NULL OR char_length(note) <= 200),
  CONSTRAINT stock_movements_source_reason_check CHECK ((
    (source = 'inventory' AND reason IN ('received', 'damaged', 'lost', 'correction', 'other') AND order_id IS NULL)
    OR (source = 'product_editor' AND reason = 'correction' AND order_id IS NULL)
    OR (source = 'order' AND reason IN ('order_dispatch', 'delivery_failed_return') AND order_id IS NOT NULL)
  ) IS TRUE),
  CONSTRAINT stock_movements_order_sign_check CHECK (
    (reason <> 'order_dispatch' OR quantity_change < 0)
    AND (reason <> 'delivery_failed_return' OR quantity_change > 0)
  )
);

CREATE INDEX stock_movements_variant_history_idx ON stock_movements (variant_id, created_at DESC);
CREATE INDEX stock_movements_order_id_idx ON stock_movements (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX stock_movements_admin_id_idx ON stock_movements (admin_id) WHERE admin_id IS NOT NULL;

CREATE TRIGGER stock_movements_immutable
BEFORE UPDATE OR DELETE ON stock_movements
FOR EACH ROW EXECUTE FUNCTION reject_row_changes();

CREATE VIEW variant_stock AS
SELECT
  variant.id AS variant_id,
  variant.product_id,
  variant.combination_key,
  variant.sku,
  variant.is_active,
  variant.low_stock_threshold,
  COALESCE(variant.stock, 0) AS on_hand,
  COALESCE(
    sum(item.quantity) FILTER (
      WHERE customer_order.status IN ('pending_confirmation', 'confirmed')
    ),
    0
  )::bigint AS reserved,
  GREATEST(
    COALESCE(variant.stock, 0)::bigint
      - COALESCE(
          sum(item.quantity) FILTER (
            WHERE customer_order.status IN ('pending_confirmation', 'confirmed')
          ),
          0
        ),
    0
  )::bigint AS available
FROM product_variants AS variant
LEFT JOIN order_items AS item ON item.variant_id = variant.id
LEFT JOIN orders AS customer_order ON customer_order.id = item.order_id
GROUP BY variant.id;
