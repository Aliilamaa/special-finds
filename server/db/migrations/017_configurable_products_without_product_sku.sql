-- A configurable Product (any active option) sells under its Variants' SKUs
-- and stores no Product SKU; a simple Product still needs one. Which kind a
-- Product is lives in product_options, so the Product service enforces the
-- Product SKU on Active saves and activation. Existing rows are unchanged.
ALTER TABLE products
  DROP CONSTRAINT products_active_basics_check,
  ADD CONSTRAINT products_active_basics_check CHECK (
    status <> 'active'
    OR (
      name IS NOT NULL
      AND slug IS NOT NULL
      AND base_price_cents IS NOT NULL
      AND base_price_cents > 0
    )
  );
