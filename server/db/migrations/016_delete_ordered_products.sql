-- A Product that appears in order history can be hard-deleted. Order lines
-- keep their own snapshot (name, SKU, options, prices, image), so only their
-- live product_id/variant_id links go: both become NULL together. Order
-- lines themselves are never removed, and their media_files stay protected
-- by order_items_image_file_id_fkey (RESTRICT).
--
-- The (product_id, variant_id) FK alone guards both links: a Variant always
-- belongs to an existing Product. A separate product_id FK would null only
-- product_id (SET NULL may only name its own columns) and strand variant_id.
ALTER TABLE order_items
  ALTER COLUMN product_id DROP NOT NULL,
  ALTER COLUMN variant_id DROP NOT NULL,
  DROP CONSTRAINT order_items_product_id_fkey,
  DROP CONSTRAINT order_items_variant_same_product_fk,
  ADD CONSTRAINT order_items_variant_same_product_fk
    FOREIGN KEY (product_id, variant_id) REFERENCES product_variants(product_id, id) ON DELETE SET NULL (product_id, variant_id),
  ADD CONSTRAINT order_items_live_link_check CHECK ((product_id IS NULL) = (variant_id IS NULL));

CREATE FUNCTION reject_order_item_changes()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Only the SET NULL from a deleted Product/Variant: by then the Product row
  -- is gone, and nothing but the two links changes. line_total_cents is
  -- generated (not yet computed in a BEFORE trigger) and follows the rest.
  IF TG_OP = 'UPDATE'
     AND NEW.product_id IS NULL AND NEW.variant_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM products WHERE id = OLD.product_id)
     AND to_jsonb(NEW) - ARRAY['product_id', 'variant_id', 'line_total_cents']
       = to_jsonb(OLD) - ARRAY['product_id', 'variant_id', 'line_total_cents'] THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;

CREATE OR REPLACE TRIGGER order_items_immutable
BEFORE UPDATE OR DELETE ON order_items
FOR EACH ROW EXECUTE FUNCTION reject_order_item_changes();

-- A deleted Variant's stock ledger leaves with it, order-linked movements
-- included (010 allowed only non-order ones, since an ordered Variant could
-- never be deleted). Orders, their lines, status history and payments are
-- separate and untouched. Nothing else may change or remove a movement.
CREATE OR REPLACE FUNCTION reject_stock_movement_changes()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE'
     AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = OLD.variant_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '55000';
END;
$$;
