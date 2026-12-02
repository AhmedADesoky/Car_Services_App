-- New tenants get the chart in the same transaction as their identity and audit event.
-- Runtime roles retain no direct ledger privileges or EXECUTE on this routine.
CREATE FUNCTION app.provision_default_ledger_accounts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
SET row_security TO on AS $$
DECLARE
  previous_tenant text := pg_catalog.current_setting('app.tenant_id', true);
BEGIN
  IF NEW.status = 'deleted' THEN
    RETURN NEW;
  END IF;

  PERFORM pg_catalog.set_config('app.tenant_id', NEW.id::text, true);
  INSERT INTO app.ledger_accounts (tenant_id, code, name, type)
  VALUES
    (NEW.id, '1000', 'Cash', 'asset'),
    (NEW.id, '1010', 'Card clearing', 'asset'),
    (NEW.id, '2100', 'Tax payable', 'liability'),
    (NEW.id, '4000', 'Service revenue', 'revenue'),
    (NEW.id, '4900', 'Discounts', 'revenue');

  PERFORM pg_catalog.set_config('app.tenant_id', coalesce(previous_tenant, ''), true);
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION app.provision_default_ledger_accounts()
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

CREATE TRIGGER provision_default_ledger_accounts
  AFTER INSERT ON app.tenants
  FOR EACH ROW EXECUTE FUNCTION app.provision_default_ledger_accounts();
