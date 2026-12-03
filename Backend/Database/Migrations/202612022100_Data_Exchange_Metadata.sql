-- Private import and export metadata. File locations and workbook content are stored by future approved services.
CREATE TABLE app.import_jobs (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  id uuid NOT NULL DEFAULT app.uuidv7(),
  kind text NOT NULL CHECK (kind IN ('customers', 'vehicles', 'services', 'workers', 'opening_history')),
  status text NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'validated', 'confirmed', 'undone', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(created_at)),
  new_rows integer CHECK (new_rows BETWEEN 0 AND 10000),
  updated_rows integer CHECK (updated_rows BETWEEN 0 AND 10000),
  error_rows integer CHECK (error_rows BETWEEN 0 AND 10000),
  confirmed_by uuid,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, confirmed_by) REFERENCES app.users(tenant_id, id),
  CHECK (num_nonnulls(new_rows, updated_rows, error_rows) IN (0, 3)),
  CHECK (new_rows::bigint + updated_rows <= 10000),
  CHECK (status NOT IN ('confirmed', 'undone') OR confirmed_by IS NOT NULL)
);

CREATE TABLE app.import_rows (
  tenant_id uuid NOT NULL,
  job_id uuid NOT NULL,
  -- One-based logical record ordinal, independent of any spreadsheet header.
  row_no integer NOT NULL CHECK (row_no BETWEEN 1 AND 10000),
  action text NOT NULL CHECK (action IN ('create', 'update', 'skip')),
  PRIMARY KEY (tenant_id, job_id, row_no),
  FOREIGN KEY (tenant_id, job_id) REFERENCES app.import_jobs(tenant_id, id)
);

CREATE TABLE app.export_jobs (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  id uuid NOT NULL DEFAULT app.uuidv7(),
  kind text NOT NULL CHECK (kind IN ('orders', 'customers', 'vehicles', 'payments', 'attendance', 'reports')),
  created_at timestamptz NOT NULL DEFAULT now() CHECK (isfinite(created_at)),
  expires_at timestamptz CHECK (isfinite(expires_at) AND expires_at >= created_at),
  requested_by uuid NOT NULL,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, requested_by) REFERENCES app.users(tenant_id, id)
);

CREATE FUNCTION app.guard_data_exchange_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
  unchanged boolean;
BEGIN
  IF TG_TABLE_NAME = 'import_rows' THEN
    unchanged := (NEW.tenant_id, NEW.job_id, NEW.row_no) IS NOT DISTINCT FROM (OLD.tenant_id, OLD.job_id, OLD.row_no);
  ELSE
    unchanged := (NEW.tenant_id, NEW.id, NEW.kind, NEW.created_at)
      IS NOT DISTINCT FROM (OLD.tenant_id, OLD.id, OLD.kind, OLD.created_at);
    IF TG_TABLE_NAME = 'export_jobs' THEN
      unchanged := unchanged AND (NEW.requested_by IS NOT DISTINCT FROM OLD.requested_by);
    END IF;
  END IF;

  IF NOT unchanged THEN
    RAISE EXCEPTION 'Data exchange identity is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER import_jobs_identity_guard BEFORE UPDATE ON app.import_jobs
  FOR EACH ROW EXECUTE FUNCTION app.guard_data_exchange_identity();
CREATE TRIGGER import_rows_identity_guard BEFORE UPDATE ON app.import_rows
  FOR EACH ROW EXECUTE FUNCTION app.guard_data_exchange_identity();
CREATE TRIGGER export_jobs_identity_guard BEFORE UPDATE ON app.export_jobs
  FOR EACH ROW EXECUTE FUNCTION app.guard_data_exchange_identity();

SELECT app.enable_tenant_rls('app.import_jobs');
SELECT app.enable_tenant_rls('app.import_rows');
SELECT app.enable_tenant_rls('app.export_jobs');

REVOKE ALL ON TABLE app.import_jobs, app.import_rows, app.export_jobs
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
REVOKE ALL ON FUNCTION app.guard_data_exchange_identity()
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
