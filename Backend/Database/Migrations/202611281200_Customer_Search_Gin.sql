-- 202611281200_Customer_Search_Gin.sql - name search plan chosen by benchmark (100k customers, see Tests/Customers):
--   1) starts with (btree prefix)   2) every typed word appears (GIN trigram, ILIKE AND)   3) typo fallback: word
--   similarity (GIN trigram, <% / <<->). Measured 0.1-45 ms; the GiST KNN index tried before was 200-380 ms.
CREATE INDEX IF NOT EXISTS customers_name_gin ON app.customers
  USING gin (name_normalized extensions.gin_trgm_ops) WHERE merged_into_id IS NULL AND anonymized_at IS NULL;
DROP INDEX IF EXISTS app.customers_name_knn;
