-- 202612061000_Station_Ai_Models.sql - Phase 9: per-station plate model (spec 3.6, 11.3).
--   plate_training_samples: fixed split (80/10/10 from the sample id, never changes), which job used it first,
--                           withdrawn when the owner switches consent off before export.
--   ai_training_jobs:       one owner request = one job. Training runs OUTSIDE the platform (Kaggle notebook 07):
--                           platform staff with ai.training download the job bundle and upload the result package.
--   tenant_ai_models:       the station's model registry: candidate -> active (owner approves) -> previous (rollback).
-- Isolation: every row carries tenant_id with RLS; a bundle contains ONE station's samples; a package is stored
-- under tenants/<id>/models/ and served only for that station.

ALTER TABLE app.plate_training_samples
  ADD COLUMN IF NOT EXISTS split text GENERATED ALWAYS AS (
    CASE WHEN ('x' || substr(md5(id::text), 1, 7))::bit(28)::int % 10 < 8 THEN 'train'
         WHEN ('x' || substr(md5(id::text), 1, 7))::bit(28)::int % 10 = 8 THEN 'val'
         ELSE 'test' END) STORED,
  ADD COLUMN IF NOT EXISTS job_id uuid,
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz;
CREATE INDEX IF NOT EXISTS plate_training_samples_new ON app.plate_training_samples (tenant_id) WHERE job_id IS NULL AND withdrawn_at IS NULL;

CREATE TABLE IF NOT EXISTS app.ai_training_jobs (
  id             uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants(id),
  kind           text NOT NULL DEFAULT 'plate' CHECK (kind = 'plate'),
  status         text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','exported','succeeded','failed','cancelled')),
  requested_by   uuid NOT NULL,
  base_version   text NOT NULL,                     -- what the new model starts from (station active, else platform)
  samples        int NOT NULL CHECK (samples >= 0),
  train_samples  int NOT NULL DEFAULT 0,
  val_samples    int NOT NULL DEFAULT 0,
  test_samples   int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  exported_at    timestamptz,
  exported_by    uuid,                              -- platform staff id (company side)
  finished_at    timestamptz,
  error          text CHECK (char_length(error) <= 500),
  model_id       uuid,
  UNIQUE (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.ai_training_jobs');
CREATE UNIQUE INDEX IF NOT EXISTS ai_training_jobs_one_open ON app.ai_training_jobs (tenant_id) WHERE status IN ('queued','exported');
REVOKE DELETE ON app.ai_training_jobs FROM app_rw;

CREATE TABLE IF NOT EXISTS app.tenant_ai_models (
  id              uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id),
  kind            text NOT NULL DEFAULT 'plate' CHECK (kind = 'plate'),
  version         text NOT NULL CHECK (version ~ '^[0-9A-Za-z.\-]{1,40}$'),
  base_version    text NOT NULL,
  job_id          uuid NOT NULL,
  status          text NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','active','previous','retired','rejected')),
  eligible        boolean NOT NULL,                 -- beats the current model on the station test set, no platform regression
  metrics         jsonb NOT NULL,
  files           jsonb NOT NULL,                   -- [{name, size, sha256}]
  storage_prefix  text NOT NULL CHECK (storage_prefix ~ '^tenants/[0-9a-f-]{36}/models/plate/[0-9A-Za-z.\-]{1,40}/$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  promoted_at     timestamptz,
  promoted_by     uuid,
  retired_at      timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind, version),
  FOREIGN KEY (tenant_id, job_id) REFERENCES app.ai_training_jobs (tenant_id, id),
  CHECK (position(tenant_id::text in storage_prefix) = 9)
);
SELECT app.enable_tenant_rls('app.tenant_ai_models');
CREATE UNIQUE INDEX IF NOT EXISTS tenant_ai_models_one_active ON app.tenant_ai_models (tenant_id, kind) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS tenant_ai_models_one_previous ON app.tenant_ai_models (tenant_id, kind) WHERE status = 'previous';
REVOKE DELETE ON app.tenant_ai_models FROM app_rw;

-- accuracy proxy per model version (1 - correction rate), cheap for the monitor
CREATE INDEX IF NOT EXISTS plate_scans_model ON app.plate_scans (tenant_id, model_version, created_at) WHERE ran_on <> 'manual';

-- -------------------------------------------------------------------------------------------- grants
GRANT SELECT, INSERT, UPDATE ON app.ai_training_jobs, app.tenant_ai_models TO app_rw;
GRANT UPDATE (withdrawn_at) ON app.plate_training_samples TO app_rw;

-- company side: only under one station's RLS context (enterTenant), only these tables
GRANT SELECT, UPDATE ON app.ai_training_jobs TO platform_rw;
GRANT SELECT, INSERT, UPDATE ON app.tenant_ai_models TO platform_rw;
GRANT SELECT (id, tenant_id, plate_key, storage_path, split, job_id, withdrawn_at, exported_at, created_at) ON app.plate_training_samples TO platform_rw;
GRANT UPDATE (job_id, exported_at) ON app.plate_training_samples TO platform_rw;
GRANT SELECT (tenant_id, plate_training) ON app.ai_consents TO platform_rw;

-- the jobs list across stations (metadata only: counts, status, dates - no plates, no photos)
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

-- company permission + roles that get it
INSERT INTO app.platform_permissions (code, category, description) VALUES
  ('ai.training', 'AI', 'Download station training bundles and upload trained station models')
ON CONFLICT (code) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description;
INSERT INTO app.platform_role_permissions (role_id, permission_code)
SELECT r.id, 'ai.training' FROM app.platform_roles r WHERE r.name IN ('Super Admin', 'Engineering')
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------- erasure covers the new tables
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.tenant_ai_models       WHERE tenant_id = p_tenant;
  DELETE FROM app.ai_training_jobs       WHERE tenant_id = p_tenant;
  DELETE FROM app.notifications          WHERE tenant_id = p_tenant;
  DELETE FROM app.push_tokens            WHERE tenant_id = p_tenant;
  DELETE FROM app.support_grants         WHERE tenant_id = p_tenant;
  DELETE FROM app.journal_lines          WHERE tenant_id = p_tenant;
  DELETE FROM app.journal_entries        WHERE tenant_id = p_tenant;
  DELETE FROM app.period_locks           WHERE tenant_id = p_tenant;
  DELETE FROM app.ledger_accounts        WHERE tenant_id = p_tenant;
  DELETE FROM app.drawer_closes          WHERE tenant_id = p_tenant;
  DELETE FROM app.daily_service_sales    WHERE tenant_id = p_tenant;
  DELETE FROM app.daily_sales            WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_logs             WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads            WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox                 WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys       WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets        WHERE tenant_id = p_tenant;
  DELETE FROM app.location_pings         WHERE tenant_id = p_tenant;
  DELETE FROM app.attendance_corrections WHERE tenant_id = p_tenant;
  DELETE FROM app.attendance_attempts    WHERE tenant_id = p_tenant;
  DELETE FROM app.attendance_records     WHERE tenant_id = p_tenant;
  DELETE FROM app.attendance_challenges  WHERE tenant_id = p_tenant;
  DELETE FROM app.receipt_documents      WHERE tenant_id = p_tenant;
  DELETE FROM app.refunds                WHERE tenant_id = p_tenant;
  DELETE FROM app.payments               WHERE tenant_id = p_tenant;
  DELETE FROM app.receipts               WHERE tenant_id = p_tenant;
  DELETE FROM app.document_counters      WHERE tenant_id = p_tenant;
  DELETE FROM app.plate_training_samples WHERE tenant_id = p_tenant;
  DELETE FROM app.ai_consents            WHERE tenant_id = p_tenant;
  DELETE FROM app.order_attachments      WHERE tenant_id = p_tenant;
  DELETE FROM app.order_events           WHERE tenant_id = p_tenant;
  DELETE FROM app.order_part_outcomes    WHERE tenant_id = p_tenant;
  DELETE FROM app.order_items            WHERE tenant_id = p_tenant;
  DELETE FROM app.orders                 WHERE tenant_id = p_tenant;
  DELETE FROM app.order_counters         WHERE tenant_id = p_tenant;
  DELETE FROM app.plate_scans            WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicle_ownerships     WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicles               WHERE tenant_id = p_tenant;
  DELETE FROM app.customers              WHERE tenant_id = p_tenant;
  DELETE FROM app.service_prices         WHERE tenant_id = p_tenant;
  DELETE FROM app.services               WHERE tenant_id = p_tenant;
  DELETE FROM app.service_categories     WHERE tenant_id = p_tenant;
  DELETE FROM app.tax_rates              WHERE tenant_id = p_tenant;
  DELETE FROM app.face_templates         WHERE tenant_id = p_tenant;
  DELETE FROM app.face_consents          WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_schedules       WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_branches        WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_profiles        WHERE tenant_id = p_tenant;
  DELETE FROM app.branches               WHERE tenant_id = p_tenant;
  DELETE FROM app.station_settings       WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_usage           WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_keys            WHERE tenant_id = p_tenant;
  PERFORM set_config('app.erasing_tenant', '', true);
END $$;
REVOKE ALL ON FUNCTION app.erase_station_security_rows(uuid) FROM PUBLIC, app_rw, platform_rw;
