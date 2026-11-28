-- Runtime roles are provisioned separately from migrations. No credentials or role creation belong here.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles
     WHERE rolname = 'usage_rw' AND rolcanlogin AND NOT rolinherit AND NOT rolsuper AND NOT rolbypassrls
       AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
  ) OR NOT EXISTS (
    SELECT FROM pg_catalog.pg_roles
     WHERE rolname = 'app_metrics_reader' AND NOT rolcanlogin AND NOT rolinherit AND NOT rolsuper
       AND NOT rolbypassrls AND NOT rolcreaterole AND NOT rolcreatedb AND NOT rolreplication
  ) THEN
    RAISE EXCEPTION 'Provision the metering login and the non-login metrics owner before migrating';
  END IF;
  IF NOT pg_catalog.pg_has_role(current_user, 'app_metrics_reader', 'USAGE')
     OR NOT pg_catalog.pg_has_role(current_user, 'app_metrics_reader', 'SET') THEN
    RAISE EXCEPTION 'The migration role must be able to manage the dedicated metrics owner';
  END IF;
END $$;

-- Schema-local revocations cannot remove global grants. Apply both for each known app creator.
DO $$
DECLARE creator name;
BEGIN
  FOR creator IN
    SELECT current_user
    UNION SELECT 'app_metrics_reader'::name
    UNION SELECT pg_catalog.pg_get_userbyid(nspowner) FROM pg_catalog.pg_namespace WHERE nspname = 'app'
    UNION SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'app'
    UNION SELECT pg_catalog.pg_get_userbyid(p.proowner) FROM pg_catalog.pg_proc p
      JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'app'
    UNION SELECT pg_catalog.pg_get_userbyid(d.defaclrole) FROM pg_catalog.pg_default_acl d
      JOIN pg_catalog.pg_namespace n ON n.oid = d.defaclnamespace WHERE n.nspname = 'app'
  LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON TABLES FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON SEQUENCES FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON FUNCTIONS FROM PUBLIC, app_rw, platform_rw, usage_rw, anon, authenticated', creator);
    IF creator <> 'app_metrics_reader' THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON TABLES FROM app_metrics_reader', creator);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON SEQUENCES FROM app_metrics_reader', creator);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I REVOKE ALL ON FUNCTIONS FROM app_metrics_reader', creator);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON TABLES FROM app_metrics_reader', creator);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON SEQUENCES FROM app_metrics_reader', creator);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA app REVOKE ALL ON FUNCTIONS FROM app_metrics_reader', creator);
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON SCHEMA app FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON ALL ROUTINES IN SCHEMA app FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE SELECT (id, station_code, display_name, default_locale, status, currency, country, time_zone, plan_id, logo_uri, accent_color)
  ON app.tenants FROM app_rw;
REVOKE SELECT (id, name) ON app.roles FROM platform_rw;
REVOKE SELECT (id, tenant_id, username, display_name, status) ON app.users FROM platform_rw;

GRANT USAGE ON SCHEMA app TO app_rw, platform_rw, usage_rw, app_metrics_reader;
GRANT EXECUTE ON FUNCTION app.uuidv7() TO app_rw, platform_rw;
GRANT EXECUTE ON FUNCTION app.current_tenant_id() TO app_rw, platform_rw, usage_rw, app_metrics_reader;
ALTER FUNCTION app.uuidv7() SET search_path TO pg_catalog, pg_temp;
ALTER FUNCTION app.current_tenant_id() SET search_path TO pg_catalog, pg_temp;
ALTER FUNCTION app.enable_tenant_rls(regclass) SET search_path TO pg_catalog, pg_temp;
ALTER FUNCTION app.touch_updated_at() SET search_path TO pg_catalog, pg_temp;

-- Station runtime: only authenticated feature paths and the public form/activation operations.
GRANT SELECT (id, station_code, display_name, default_locale, status, plan_id) ON app.tenants TO app_rw;
GRANT SELECT (id, code, limits) ON app.plans TO app_rw;
GRANT SELECT ON app.permissions TO app_rw;
GRANT SELECT (id, tenant_id, username, display_name, password_hash, status, must_change_password, mfa_type,
              mfa_secret, mfa_pending_secret, mfa_last_step, locale, perm_version) ON app.users TO app_rw;
GRANT UPDATE (password_hash, status, must_change_password, mfa_type, mfa_secret, mfa_pending_secret,
              mfa_last_step, mfa_enabled_at, password_changed_at, perm_version, last_login_at, updated_at) ON app.users TO app_rw;
GRANT SELECT, DELETE ON app.roles, app.role_permissions, app.user_roles TO app_rw;
GRANT INSERT (tenant_id, name, is_system, description) ON app.roles TO app_rw;
GRANT INSERT (tenant_id, role_id, permission_code, scope) ON app.role_permissions TO app_rw;
GRANT INSERT (tenant_id, user_id, role_id) ON app.user_roles TO app_rw;
GRANT SELECT (id, tenant_id, user_id, platform, model, app_version, bound_at, revoked_at) ON app.devices TO app_rw;
GRANT INSERT (tenant_id, platform, model, os_version, app_version) ON app.devices TO app_rw;
GRANT UPDATE (user_id) ON app.devices TO app_rw;
GRANT SELECT (id, tenant_id, user_id, device_id, family_id, token_hash, expires_at, rotated_at, revoked_at, created_at)
  ON app.refresh_tokens TO app_rw;
GRANT INSERT (tenant_id, user_id, device_id, family_id, token_hash, expires_at) ON app.refresh_tokens TO app_rw;
GRANT UPDATE (rotated_at, revoked_at) ON app.refresh_tokens TO app_rw;
GRANT SELECT (username, success, reason, at) ON app.login_attempts TO app_rw;
GRANT INSERT (tenant_id, username, device_id, ip, success, reason) ON app.login_attempts TO app_rw;
GRANT SELECT (user_id, code_hash, used_at) ON app.user_recovery_codes TO app_rw;
GRANT INSERT (tenant_id, user_id, code_hash), UPDATE (used_at), DELETE ON app.user_recovery_codes TO app_rw;
GRANT SELECT (id, user_id, token_hash, expires_at, used_at, revoked_at), UPDATE (used_at) ON app.owner_invitations TO app_rw;
GRANT INSERT (id, plan_code, business_name, business_name_ar, contact_name, contact_phone, contact_email,
              city, branches_count, workers_count, message, locale, source_ip_hash) ON app.station_requests TO app_rw;

-- Company-owned records can carry a station reference. The reference does not confer tenant access.
COMMENT ON TABLE app.platform_audit_logs IS 'Company-owned append-only audit records. tenant_id labels a target and is not the record owner.';
COMMENT ON TABLE app.platform_audit_head IS 'Company-owned serialization state for the audit chain.';
COMMENT ON TABLE app.station_requests IS 'Company-owned intake. app_rw may submit form fields; only platform_rw may see and review submissions.';
ALTER TABLE app.platform_audit_logs ADD COLUMN hash_version smallint NOT NULL DEFAULT 1 CHECK (hash_version IN (1, 2));
GRANT SELECT ON app.platform_audit_logs TO platform_rw;
GRANT INSERT (seq, actor_id, actor_email, action, target_type, target_id, tenant_id, details, ip, at, prev_hash, hash, hash_version)
  ON app.platform_audit_logs TO platform_rw;
GRANT SELECT, UPDATE (last_seq, last_hash) ON app.platform_audit_head TO platform_rw;
GRANT SELECT (id, status, plan_code, business_name, business_name_ar, contact_name, contact_phone, contact_email,
              city, branches_count, workers_count, message, locale, created_at, reviewed_by, reviewed_at, review_note, tenant_id)
  ON app.station_requests TO platform_rw;
GRANT UPDATE (status, review_note, reviewed_by, reviewed_at, tenant_id) ON app.station_requests TO platform_rw;

GRANT SELECT, INSERT (name, description) ON app.platform_departments TO platform_rw;
GRANT SELECT ON app.platform_permissions TO platform_rw;
GRANT SELECT, INSERT (name, description), UPDATE (description), DELETE ON app.platform_roles TO platform_rw;
GRANT SELECT, INSERT (role_id, permission_code), DELETE ON app.platform_role_permissions TO platform_rw;
GRANT SELECT ON app.platform_users TO platform_rw;
GRANT INSERT (email, full_name, password_hash, status, department_id, must_change_password, created_by)
  ON app.platform_users TO platform_rw;
GRANT UPDATE (full_name, department_id, password_hash, status, must_change_password, mfa_secret, mfa_enabled,
              mfa_last_step, perm_version, last_login_at) ON app.platform_users TO platform_rw;
GRANT SELECT, INSERT (user_id, role_id), DELETE ON app.platform_user_roles TO platform_rw;
GRANT SELECT (id, user_id, family_id, token_hash, expires_at, rotated_at, revoked_at),
      INSERT (user_id, family_id, token_hash, expires_at, ip, user_agent), UPDATE (rotated_at, revoked_at)
  ON app.platform_refresh_tokens TO platform_rw;
GRANT SELECT (email, success, reason, at), INSERT (email, success, reason, ip) ON app.platform_login_attempts TO platform_rw;
GRANT SELECT, UPDATE (name, limits, price_monthly, is_active) ON app.plans TO platform_rw;
GRANT SELECT (id, station_code, legal_name, display_name, tax_reg_no, country, currency, time_zone, default_locale,
              plan_id, status, isolation_mode, storage_prefix, logo_uri, accent_color, deletion_scheduled_at,
              created_at, updated_at, contact_name, contact_phone, contact_email, source_request_id)
  ON app.tenants TO platform_rw;
GRANT INSERT (station_code, legal_name, display_name, tax_reg_no, country, currency, time_zone, default_locale,
              plan_id, status, contact_name, contact_phone, contact_email, source_request_id)
  ON app.tenants TO platform_rw;
GRANT UPDATE (display_name, legal_name, tax_reg_no, plan_id, storage_prefix, contact_name, contact_phone,
              contact_email, status, deletion_scheduled_at) ON app.tenants TO platform_rw;
GRANT INSERT (tenant_id, name, is_system), SELECT (id) ON app.roles TO platform_rw;
GRANT INSERT (tenant_id, role_id, permission_code, scope) ON app.role_permissions TO platform_rw;
GRANT INSERT (tenant_id, user_id, role_id) ON app.user_roles TO platform_rw;
GRANT INSERT (tenant_id, username, display_name, password_hash, status, must_change_password, locale),
      SELECT (id, tenant_id, username, display_name, status) ON app.users TO platform_rw;
GRANT SELECT (id, tenant_id, user_id, created_at, expires_at, used_at, revoked_at),
      INSERT (tenant_id, user_id, token_hash, expires_at, created_by_platform_user), UPDATE (revoked_at)
  ON app.owner_invitations TO platform_rw;

SELECT app.enable_tenant_rls('app.tenant_usage');
COMMENT ON TABLE app.tenant_usage IS 'Tenant-owned usage counters. The metering login writes in the tenant transaction; Admin only sees a current-month aggregate.';
GRANT SELECT (tenant_id, period, plate_scans), INSERT (tenant_id, period, plate_scans), UPDATE (plate_scans)
  ON app.tenant_usage TO usage_rw;
CREATE INDEX refresh_tokens_active_family ON app.refresh_tokens (tenant_id, user_id, device_id, family_id)
  WHERE revoked_at IS NULL AND rotated_at IS NULL;

-- No runtime can assume this owner. Its only reads are the columns projected by these fixed aggregate bodies.
GRANT SELECT (id, status) ON app.tenants TO app_metrics_reader;
GRANT SELECT (tenant_id, status) ON app.users TO app_metrics_reader;
GRANT SELECT (tenant_id, revoked_at) ON app.devices TO app_metrics_reader;
GRANT SELECT (tenant_id, period, plate_scans) ON app.tenant_usage TO app_metrics_reader;
CREATE POLICY admin_metrics_read ON app.users FOR SELECT TO app_metrics_reader USING (true);
CREATE POLICY admin_metrics_read ON app.devices FOR SELECT TO app_metrics_reader USING (true);
CREATE POLICY admin_metrics_read ON app.tenant_usage FOR SELECT TO app_metrics_reader
  USING (period = date_trunc('month', current_timestamp AT TIME ZONE 'UTC')::date);
CREATE POLICY admin_metrics_month_guard ON app.tenant_usage AS RESTRICTIVE FOR SELECT TO app_metrics_reader
  USING (period = date_trunc('month', current_timestamp AT TIME ZONE 'UTC')::date);

CREATE OR REPLACE FUNCTION app.platform_tenant_counts()
RETURNS TABLE (tenant_id uuid, active_users int, invited_users int, devices int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
  SELECT t.id, COALESCE(u.active_users, 0), COALESCE(u.invited_users, 0), COALESCE(d.devices, 0)
    FROM app.tenants t
    LEFT JOIN (
      SELECT tenant_id, count(*) FILTER (WHERE status = 'active')::int AS active_users,
                        count(*) FILTER (WHERE status = 'invited')::int AS invited_users
        FROM app.users GROUP BY tenant_id
    ) u ON u.tenant_id = t.id
    LEFT JOIN (
      SELECT tenant_id, count(*)::int AS devices FROM app.devices WHERE revoked_at IS NULL GROUP BY tenant_id
    ) d ON d.tenant_id = t.id
   WHERE t.status <> 'deleted'
$$;

CREATE FUNCTION app.admin_current_tenant_usage()
RETURNS TABLE (tenant_id uuid, plate_scans int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
  SELECT u.tenant_id, u.plate_scans
    FROM app.tenant_usage u JOIN app.tenants t ON t.id = u.tenant_id
   WHERE u.period = date_trunc('month', current_timestamp AT TIME ZONE 'UTC')::date
     AND t.status <> 'deleted'
$$;

GRANT CREATE ON SCHEMA app TO app_metrics_reader;
ALTER FUNCTION app.platform_tenant_counts() OWNER TO app_metrics_reader;
ALTER FUNCTION app.admin_current_tenant_usage() OWNER TO app_metrics_reader;
REVOKE CREATE ON SCHEMA app FROM app_metrics_reader;
REVOKE ALL ON FUNCTION app.platform_tenant_counts(), app.admin_current_tenant_usage() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.platform_tenant_counts(), app.admin_current_tenant_usage() TO platform_rw;
