-- 202611291100_Order_Number_Fix.sql
-- A branch without a receipt prefix numbers its orders "A-1001": the prefix may be ONE character.
ALTER TABLE app.orders DROP CONSTRAINT IF EXISTS orders_number_check;
ALTER TABLE app.orders ADD CONSTRAINT orders_number_check CHECK (number ~ '^[A-Z0-9-]{1,10}-[0-9]{4,9}$');
