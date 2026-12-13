-- 202612061400_Training_Outbox_Grant.sql - the Admin API tells the station owner about a trained model through the
-- station outbox; INSERT ... ON CONFLICT (tenant_id, dedupe_key) DO NOTHING needs to read those two columns (never the
-- encrypted payload).
GRANT SELECT (tenant_id, dedupe_key) ON app.outbox TO platform_rw;
