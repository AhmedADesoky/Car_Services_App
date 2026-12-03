-- 202611301400_Order_Item_Order.sql
-- Jobs added in ONE transaction (a new order with 3 services) all got the same created_at (now() = transaction start),
-- so "in the order they were added" was a tie broken at random (car history, receipt lines, order screens).
-- clock_timestamp() is the real insert moment: strictly increasing inside a transaction.
ALTER TABLE app.order_items ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE app.order_events ALTER COLUMN at SET DEFAULT clock_timestamp();
ALTER TABLE app.order_part_outcomes ALTER COLUMN created_at SET DEFAULT clock_timestamp();
