-- The directory may read a fixed public-to-authorized-staff projection. Runtime
-- principals still have no access to the profile table or its protected fields.
CREATE VIEW app.worker_directory WITH (security_barrier = true) AS
SELECT p.id, p.tenant_id, p.user_id, p.employee_code, p.full_name_ar, p.full_name_en,
       p.job_title, p.employment_type, p.status, p.primary_branch_id
FROM app.worker_profiles p
WHERE p.tenant_id = app.current_tenant_id();

REVOKE ALL ON TABLE app.worker_directory
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
GRANT SELECT ON TABLE app.worker_directory TO app_rw;
