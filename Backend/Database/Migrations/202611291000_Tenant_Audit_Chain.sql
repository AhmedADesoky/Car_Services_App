
-- Tenant-owned append-only audit log.
-- Each tenant has an independent hash chain.
-- The Station runtime can append approved events through one function. It has no table privileges.

CREATE TABLE app.tenant_audit_logs (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  seq bigint NOT NULL CHECK (seq > 0),
  actor_user_id uuid NOT NULL,
  action text NOT NULL CHECK (
    length(action) BETWEEN 1 AND 100
  ),
  target_type text NOT NULL CHECK (target_type IN ('role', 'user')),
  target_id text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(details) = 'object'),
  at timestamptz NOT NULL,
  prev_hash text NOT NULL CHECK (prev_hash = 'GENESIS' OR prev_hash ~ '^[0-9a-f]{64}$'),
  hash text NOT NULL CHECK (
    hash ~ '^[0-9a-f]{64}$'
  ),
  PRIMARY KEY (tenant_id, seq)
);

CREATE INDEX tenant_audit_logs_by_time
  ON app.tenant_audit_logs (tenant_id, at DESC, seq DESC);

CREATE INDEX tenant_audit_logs_by_target
  ON app.tenant_audit_logs
    (tenant_id, target_type, target_id, seq DESC);

SELECT app.enable_tenant_rls('app.tenant_audit_logs');

REVOKE ALL ON TABLE app.tenant_audit_logs
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;

CREATE FUNCTION app.tenant_audit_hash(
  tenant uuid, event_seq bigint, actor uuid, event_action text, entity_type text,
  entity_id text, event_details jsonb, event_at timestamptz, previous_hash text
)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO pg_catalog, pg_temp
AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(
      'tenant-audit-v1', tenant::text, event_seq::text, actor::text, event_action, entity_type,
      entity_id, event_details, EXTRACT(EPOCH FROM event_at)::text, previous_hash
    )::text, 'UTF8'
  )), 'hex');
$$;

-- The database determines chain links for every insert while holding the tenant's transaction lock.
CREATE FUNCTION app.validate_tenant_audit_append()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, pg_temp
AS $$
DECLARE
  previous record;
BEGIN
  IF NEW.seq IS NOT NULL OR NEW.at IS NOT NULL OR NEW.prev_hash IS NOT NULL OR NEW.hash IS NOT NULL THEN
    RAISE EXCEPTION 'Tenant audit chain fields are database managed' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    1886151030,
    pg_catalog.hashtext(NEW.tenant_id::text)
  );

  SELECT seq, hash
    INTO previous
    FROM app.tenant_audit_logs
   WHERE tenant_id = NEW.tenant_id
   ORDER BY seq DESC
   LIMIT 1;

  NEW.seq := COALESCE(previous.seq + 1, 1);
  NEW.prev_hash := COALESCE(previous.hash, 'GENESIS');
  NEW.at := pg_catalog.clock_timestamp();
  NEW.hash := app.tenant_audit_hash(
    NEW.tenant_id, NEW.seq, NEW.actor_user_id, NEW.action, NEW.target_type,
    NEW.target_id, NEW.details, NEW.at, NEW.prev_hash
  );
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenant_audit_validate_append
BEFORE INSERT ON app.tenant_audit_logs
FOR EACH ROW
EXECUTE FUNCTION app.validate_tenant_audit_append();

-- Audit records cannot be modified or deleted.
CREATE FUNCTION app.reject_tenant_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Tenant audit records are append-only'
    USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER tenant_audit_reject_update
BEFORE UPDATE OR DELETE ON app.tenant_audit_logs
FOR EACH ROW
EXECUTE FUNCTION app.reject_tenant_audit_mutation();

CREATE TRIGGER tenant_audit_reject_truncate
BEFORE TRUNCATE ON app.tenant_audit_logs
FOR EACH STATEMENT
EXECUTE FUNCTION app.reject_tenant_audit_mutation();

CREATE FUNCTION app.append_tenant_access_audit(actor uuid, event_action text, target uuid)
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
    ELSE
      RAISE EXCEPTION 'Invalid station audit action' USING ERRCODE = '22023';
  END CASE;

  INSERT INTO app.tenant_audit_logs (tenant_id, actor_user_id, action, target_type, target_id)
  VALUES (tenant, actor, event_action, entity_type, target::text);
END;
$$;

REVOKE ALL ON FUNCTION app.tenant_audit_hash(uuid, bigint, uuid, text, text, text, jsonb, timestamptz, text),
  app.validate_tenant_audit_append(), app.reject_tenant_audit_mutation(), app.append_tenant_access_audit(uuid, text, uuid)
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.append_tenant_access_audit(uuid, text, uuid) TO app_rw;
