-- A low-stock threshold is an explicit whole number from 0 (Step 4F): 0 is a
-- saved setting distinct from no threshold (NULL). With 0 a variant is never
-- Low stock, only In or Out. There is still no default. The upper bound stays
-- an application limit (shared/limits.js), like the other catalogue limits.
ALTER TABLE product_variants
  DROP CONSTRAINT product_variants_threshold_check,
  ADD CONSTRAINT product_variants_threshold_check CHECK (low_stock_threshold IS NULL OR low_stock_threshold >= 0);
