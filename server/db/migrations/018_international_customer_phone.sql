-- Customer phone numbers are canonical E.164 for any country, not Lebanon
-- only: the application parses and validates them (shared/phone.js), and this
-- constraint keeps the stored shape honest. Existing +961 rows already match,
-- so no Order is rewritten.
ALTER TABLE orders
  DROP CONSTRAINT orders_customer_phone_check,
  ADD CONSTRAINT orders_customer_phone_check CHECK (
    customer_phone ~ '^\+[1-9][0-9]{6,14}$'
  );
