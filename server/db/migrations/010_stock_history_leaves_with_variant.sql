-- A never-ordered Product can be hard-deleted even after stock was entered
-- for it: its stock history leaves together with its variants. Nothing else
-- may change or remove a movement. A variant with any order line can never
-- be deleted (order_items RESTRICT), so the history of ordered products, and
-- every order-linked movement, always stays.
ALTER TABLE stock_movements
  DROP CONSTRAINT stock_movements_variant_id_fkey,
  ADD CONSTRAINT stock_movements_variant_id_fkey
    FOREIGN KEY (variant_id) REFERENCES product_variants(id) ON DELETE CASCADE;

CREATE FUNCTION reject_stock_movement_changes()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Only the cascade from a deleted variant: by then the variant row is gone.
  IF TG_OP = 'DELETE'
     AND OLD.order_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = OLD.variant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE OR REPLACE TRIGGER stock_movements_immutable
BEFORE UPDATE OR DELETE ON stock_movements
FOR EACH ROW EXECUTE FUNCTION reject_stock_movement_changes();
