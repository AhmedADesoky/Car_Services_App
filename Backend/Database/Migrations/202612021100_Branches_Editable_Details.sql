ALTER TABLE app.branches
  ADD COLUMN address text CHECK (char_length(btrim(address)) BETWEEN 1 AND 500),
  ADD COLUMN phone text CHECK (phone ~ '^[+][1-9][0-9]{7,14}$'),
  ADD COLUMN opening_hours jsonb CHECK (jsonb_typeof(opening_hours) = 'object'),
  ADD COLUMN receipt_prefix text CHECK (receipt_prefix ~ '^[A-Z0-9-]{2,10}$');

GRANT UPDATE (name, address, phone, opening_hours, receipt_prefix) ON app.branches TO app_rw;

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
    WHEN 'branch.geofence_replace', 'branch.details_update' THEN
      entity_type := 'branch';
      IF NOT EXISTS (SELECT FROM app.branches WHERE tenant_id = tenant AND id = target) THEN
        RAISE EXCEPTION 'Invalid station audit target' USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid station audit action' USING ERRCODE = '22023';
  END CASE;

  INSERT INTO app.tenant_audit_logs (tenant_id, actor_user_id, action, target_type, target_id)
  VALUES (tenant, actor, event_action, entity_type, target::text);
END;
$$;
