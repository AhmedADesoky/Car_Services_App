CREATE TABLE app.tenant_settings (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  key text NOT NULL CHECK (key = 'arabic_indic_digits'),
  value jsonb NOT NULL CHECK (jsonb_typeof(value) = 'boolean'),
  PRIMARY KEY (tenant_id, key)
);
SELECT app.enable_tenant_rls('app.tenant_settings');

REVOKE ALL ON TABLE app.tenant_settings
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
GRANT INSERT (tenant_id, key, value), SELECT (tenant_id, key, value), UPDATE (value)
  ON app.tenant_settings TO app_rw;

-- Store only ciphertext here when a provider and tenant key contract have been approved.
CREATE TABLE app.integrations (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  type text NOT NULL CHECK (type IN ('whatsapp', 'payment', 'sms', 'email', 'e_receipt')),
  config jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  secret bytea CHECK (octet_length(secret) > 0),
  status text NOT NULL CHECK (btrim(status) <> ''),
  last_checked_at timestamptz CHECK (isfinite(last_checked_at)),
  PRIMARY KEY (tenant_id, type)
);
SELECT app.enable_tenant_rls('app.integrations');
REVOKE ALL ON TABLE app.integrations
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

ALTER TABLE app.tenant_audit_logs
  DROP CONSTRAINT tenant_audit_logs_target_type_check,
  ADD CONSTRAINT tenant_audit_logs_target_type_check CHECK (
    target_type IN ('role', 'user', 'branch', 'device', 'worker', 'tenant')
  );

CREATE OR REPLACE FUNCTION app.append_tenant_access_audit(actor uuid, event_action text, target uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
SET row_security TO on
AS $$
DECLARE
  tenant uuid := app.current_tenant_id();
  entity_type text;
BEGIN
  IF session_user <> 'app_rw' OR tenant IS NULL THEN
    RAISE EXCEPTION 'Station audit requires a tenant-scoped runtime session' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (SELECT FROM app.users WHERE tenant_id = tenant AND id = actor AND status = 'active') THEN
    RAISE EXCEPTION 'Invalid station audit actor' USING ERRCODE = '42501';
  END IF;

  CASE event_action
    WHEN 'access.role.create', 'access.role.permissions_replace', 'access.role.delete' THEN
      entity_type := 'role';
      IF NOT EXISTS (SELECT FROM app.roles WHERE tenant_id = tenant AND id = target) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    WHEN 'access.user.roles_replace', 'access.user.branches_replace', 'access.user.sign_out' THEN
      entity_type := 'user';
      IF NOT EXISTS (SELECT FROM app.users WHERE tenant_id = tenant AND id = target) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    WHEN 'access.user.language_update' THEN
      entity_type := 'user';
      IF target IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'Station language changes require the current account' USING ERRCODE = '42501';
      END IF;
    WHEN 'access.device.sign_out' THEN
      entity_type := 'device';
      IF NOT EXISTS (SELECT FROM app.devices WHERE tenant_id = tenant AND id = target
                     AND user_id IS NOT NULL AND revoked_at IS NULL) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    WHEN 'branch.geofence_replace', 'branch.details_update' THEN
      entity_type := 'branch';
      IF NOT EXISTS (SELECT FROM app.branches WHERE tenant_id = tenant AND id = target) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    WHEN 'tenant.settings.arabic_indic_digits_update' THEN
      entity_type := 'tenant';
      IF target IS DISTINCT FROM tenant THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    WHEN 'worker.job_title_update' THEN
      entity_type := 'worker';
      IF NOT EXISTS (SELECT FROM app.worker_profiles WHERE tenant_id = tenant AND id = target) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid station audit action' USING ERRCODE = '22023';
  END CASE;

  INSERT INTO app.tenant_audit_logs (tenant_id, actor_user_id, action, target_type, target_id)
  VALUES (tenant, actor, event_action, entity_type, target::text);
END;
$$;
