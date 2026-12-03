-- 202611281300_Customer_Search_No_Pending.sql
-- GIN "fastupdate" parks new rows in a pending list that EVERY search scans linearly until (auto)vacuum merges it.
-- After a bulk import (100k customers) name search took 3.2 s instead of 16 ms. Customers are added a few at a time,
-- so the slightly slower insert is the right trade: searches stay fast right after any import.
ALTER INDEX app.customers_name_gin SET (fastupdate = off);
SELECT pg_catalog.gin_clean_pending_list('app.customers_name_gin'::regclass);
