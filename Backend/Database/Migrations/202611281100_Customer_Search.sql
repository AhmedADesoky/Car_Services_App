-- 202611281100_Customer_Search.sql - fast name search at 100k+ customers (phase 3 gate: p95 < 250 ms)
-- A GIN trigram index finds similar names but cannot ORDER them; with many similar names ("Maryam Al-...") the
-- database had to rank thousands of rows. A GiST trigram index answers "the N closest names" directly (KNN, <->),
-- and with btree_gist the station id is part of the same index, so one station never scans another's names.
CREATE INDEX IF NOT EXISTS customers_name_knn ON app.customers
  USING gist (tenant_id, name_normalized extensions.gist_trgm_ops) WHERE merged_into_id IS NULL AND anonymized_at IS NULL;
CREATE INDEX IF NOT EXISTS customers_name_prefix_active ON app.customers (tenant_id, name_normalized text_pattern_ops)
  WHERE merged_into_id IS NULL AND anonymized_at IS NULL;
DROP INDEX IF EXISTS app.customers_name_trgm;
DROP INDEX IF EXISTS app.customers_name_prefix;
