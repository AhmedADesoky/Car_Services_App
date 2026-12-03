-- 202611281400_Customer_Indexes.sql
-- 1) Foreign keys need an index on the REFERENCING column: deleting / merging a customer checks every row that
--    points to it. Without these, erasing a 100k-customer station timed out (one full scan per deleted row).
CREATE INDEX IF NOT EXISTS customers_merged_into ON app.customers (tenant_id, merged_into_id) WHERE merged_into_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vehicle_ownerships_customer ON app.vehicle_ownerships (tenant_id, customer_id);
CREATE INDEX IF NOT EXISTS vehicle_ownerships_vehicle ON app.vehicle_ownerships (tenant_id, vehicle_id);
CREATE INDEX IF NOT EXISTS plate_scans_vehicle ON app.plate_scans (tenant_id, vehicle_id) WHERE vehicle_id IS NOT NULL;

-- 2) Name search per station: the station id is IN the trigram index (btree_gin), so a station with 1,000
--    customers is not slowed down by other stations' millions of names.
CREATE EXTENSION IF NOT EXISTS btree_gin WITH SCHEMA extensions;
CREATE INDEX IF NOT EXISTS customers_name_gin_tenant ON app.customers
  USING gin (tenant_id, name_normalized extensions.gin_trgm_ops) WITH (fastupdate = off)
  WHERE merged_into_id IS NULL AND anonymized_at IS NULL;
DROP INDEX IF EXISTS app.customers_name_gin;
