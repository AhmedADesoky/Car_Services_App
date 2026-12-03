-- 202611261100_Station_Erasure.sql
-- The station audit log is append-only. The ONE sanctioned way to remove it is erasing a whole station
-- (end of the 30-day deletion period, or test clean-up). Only the migration / operations role may call it.
CREATE OR REPLACE FUNCTION app.audit_logs_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.erasing_tenant', true) = OLD.tenant_id::text THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs       WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads      WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox           WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets  WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_keys      WHERE tenant_id = p_tenant;   -- crypto-shredding: without the key, any copy is unreadable
  PERFORM set_config('app.erasing_tenant', '', true);
END $$;
REVOKE ALL ON FUNCTION app.erase_station_security_rows(uuid) FROM PUBLIC, app_rw, platform_rw;
