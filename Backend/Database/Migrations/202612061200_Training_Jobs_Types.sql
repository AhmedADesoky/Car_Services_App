-- 202612061200_Training_Jobs_Types.sql - platform_training_jobs(): station code / name are not plain text columns,
-- cast them so the result matches the declared table type.
CREATE OR REPLACE FUNCTION app.platform_training_jobs()
RETURNS TABLE (id uuid, tenant_id uuid, station_code text, station_name text, status text, base_version text, samples int,
               train_samples int, val_samples int, test_samples int, created_at timestamptz, exported_at timestamptz,
               finished_at timestamptz, error text, model_version text, model_status text, model_eligible boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
DECLARE t record;
BEGIN
  FOR t IN SELECT x.id, x.station_code, x.display_name FROM app.tenants x WHERE x.status <> 'deleted' LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    RETURN QUERY
      SELECT j.id, j.tenant_id, t.station_code::text, t.display_name::text, j.status, j.base_version, j.samples, j.train_samples, j.val_samples,
             j.test_samples, j.created_at, j.exported_at, j.finished_at, j.error, m.version, m.status, m.eligible
        FROM app.ai_training_jobs j LEFT JOIN app.tenant_ai_models m ON m.id = j.model_id
       ORDER BY j.created_at DESC LIMIT 50;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
REVOKE ALL ON FUNCTION app.platform_training_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.platform_training_jobs() TO platform_rw;
