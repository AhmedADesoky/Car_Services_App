CREATE OR REPLACE VIEW app.worker_directory WITH (security_barrier = true) AS
SELECT p.id, p.tenant_id, p.user_id, p.employee_code, p.full_name_ar, p.full_name_en,
       p.job_title, p.employment_type, p.status, p.primary_branch_id, p.version
FROM app.worker_profiles p
WHERE p.tenant_id = app.current_tenant_id();

-- Only this non-sensitive field is writable through the routine. Profile table ACLs stay denied.
CREATE FUNCTION app.update_worker_job_title(target uuid, expected_version integer, new_title text)
RETURNS integer
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path TO pg_catalog, pg_temp
SET row_security TO on
AS $$
  UPDATE app.worker_profiles
     SET job_title = new_title, version = version + 1, updated_at = statement_timestamp()
   WHERE session_user = 'app_rw'
     AND tenant_id = app.current_tenant_id() AND id = target AND version = expected_version
     AND status IN ('invited', 'active', 'suspended')
     AND (new_title IS NULL OR btrim(new_title) = new_title AND char_length(new_title) BETWEEN 1 AND 120)
  RETURNING version;
$$;

REVOKE ALL ON FUNCTION app.update_worker_job_title(uuid, integer, text)
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
GRANT EXECUTE ON FUNCTION app.update_worker_job_title(uuid, integer, text) TO app_rw;
