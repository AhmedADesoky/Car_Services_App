-- Add geofence storage to the existing tenant-scoped branch identity.
ALTER TABLE app.branches
  ADD COLUMN geo_center_lat numeric(9,6) CHECK (geo_center_lat BETWEEN -90 AND 90),
  ADD COLUMN geo_center_lng numeric(9,6) CHECK (geo_center_lng BETWEEN -180 AND 180),
  ADD COLUMN geofence_radius_m integer NOT NULL DEFAULT 100 CHECK (geofence_radius_m BETWEEN 30 AND 1000),
  ADD COLUMN geofence_polygon jsonb,
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  ADD CONSTRAINT branches_geofence_shape CHECK (
    (geo_center_lat IS NULL) = (geo_center_lng IS NULL)
    AND CASE
      WHEN geofence_polygon IS NULL THEN true
      WHEN jsonb_typeof(geofence_polygon) = 'array'
        THEN geo_center_lat IS NULL AND jsonb_array_length(geofence_polygon) BETWEEN 3 AND 50
      ELSE false
    END
  );

GRANT UPDATE (geo_center_lat, geo_center_lng, geofence_radius_m, geofence_polygon, version) ON app.branches TO app_rw;

-- Extend the existing Station audit boundary for this approved branch target and action.
ALTER TABLE app.tenant_audit_logs
  DROP CONSTRAINT tenant_audit_logs_target_type_check,
  ADD CONSTRAINT tenant_audit_logs_target_type_check CHECK (target_type IN ('role', 'user', 'branch'));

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
    WHEN 'branch.geofence_replace' THEN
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
