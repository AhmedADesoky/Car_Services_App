-- 202612111400_Ai_Data_Pool.sql - the company's own training-data pool (admin console "Data" page).
--
-- Stations can DONATE data to improve the shared plate / liveness models. The pool keeps the picture and its label
-- only: no station, no worker, no branch, no location, no exact time (month only), no EXIF. Two opt-ins:
--   * plates:   the owner switches "data donation" on (text ai-data-v1); needs plate photo sharing on as well.
--   * faces:    the station has donation on AND the worker personally agrees (text face-data-v1) on their phone.
--               Only a 256 px face crop of a check-in is kept (no room / place), never the full camera frame.
-- donor / subject are keyed hashes (HMAC with a key nobody can read): they let a station or worker withdraw their
-- not-yet-exported data and keep one person in one split, without saying who they are.

ALTER TABLE app.ai_consents ADD COLUMN IF NOT EXISTS data_donation boolean NOT NULL DEFAULT false;
ALTER TABLE app.ai_consents ADD COLUMN IF NOT EXISTS donation_text_version text;
ALTER TABLE app.ai_consents ADD COLUMN IF NOT EXISTS donation_set_at timestamptz;
ALTER TABLE app.plate_training_samples ADD COLUMN IF NOT EXISTS donated_at timestamptz;
CREATE INDEX IF NOT EXISTS plate_training_to_donate ON app.plate_training_samples (tenant_id, created_at) WHERE donated_at IS NULL AND withdrawn_at IS NULL;

-- one worker's own agreement to donate check-in face crops (separate from the face check consent)
CREATE TABLE IF NOT EXISTS app.face_data_consents (
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  user_id      uuid NOT NULL,
  granted      boolean NOT NULL DEFAULT false,
  text_version text NOT NULL,
  set_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
SELECT app.enable_tenant_rls('app.face_data_consents');
REVOKE DELETE ON app.face_data_consents FROM app_rw;

-- face crops waiting for the next collection run (station side, under RLS; deleted once moved into the pool)
CREATE TABLE IF NOT EXISTS app.face_data_staging (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  user_id       uuid NOT NULL,
  subject       text NOT NULL,
  storage_path  text NOT NULL CHECK (storage_path ~ '^staging/liveness/[0-9a-f-]{36}\.jpg$'),
  label         jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (storage_path)
);
SELECT app.enable_tenant_rls('app.face_data_staging');
CREATE INDEX IF NOT EXISTS face_data_staging_user ON app.face_data_staging (tenant_id, user_id);

-- the key behind donor / subject hashes: one row, no grants to anyone
CREATE TABLE IF NOT EXISTS app.ai_data_secret (id int PRIMARY KEY CHECK (id = 1), k bytea NOT NULL);
INSERT INTO app.ai_data_secret (id, k) VALUES (1, extensions.gen_random_bytes(32)) ON CONFLICT (id) DO NOTHING;
REVOKE ALL ON app.ai_data_secret FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.ai_data_donor(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
  SELECT 'd_' || left(encode(extensions.hmac(convert_to('donor:' || p_tenant::text, 'UTF8'), (SELECT k FROM app.ai_data_secret WHERE id = 1), 'sha256'), 'hex'), 24)
$$;
CREATE OR REPLACE FUNCTION app.ai_data_subject(p_tenant uuid, p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
  SELECT 's_' || left(encode(extensions.hmac(convert_to('subject:' || p_tenant::text || ':' || p_user::text, 'UTF8'), (SELECT k FROM app.ai_data_secret WHERE id = 1), 'sha256'), 'hex'), 24)
$$;
REVOKE ALL ON FUNCTION app.ai_data_donor(uuid), app.ai_data_subject(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_data_donor(uuid), app.ai_data_subject(uuid, uuid) TO app_rw, platform_rw;

-- the pool itself (company side only; no tenant_id on purpose)
CREATE TABLE IF NOT EXISTS app.ai_data_samples (
  id              uuid PRIMARY KEY DEFAULT app.uuidv7(),
  kind            text NOT NULL CHECK (kind IN ('plate','liveness')),
  storage_path    text NOT NULL UNIQUE CHECK (storage_path ~ '^(plate|liveness)/[0-9a-f-]{36}\.jpg$'),
  label           jsonb NOT NULL,
  conditions      jsonb NOT NULL DEFAULT '{}'::jsonb,
  donor           text NOT NULL,
  subject         text,
  captured_month  date NOT NULL,
  consent_version text NOT NULL,
  status          text NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','rejected')),
  reviewed_by     uuid,
  reviewed_at     timestamptz,
  exported_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_data_samples_list ON app.ai_data_samples (kind, status, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_data_samples_donor ON app.ai_data_samples (donor) WHERE exported_at IS NULL;
CREATE INDEX IF NOT EXISTS ai_data_samples_subject ON app.ai_data_samples (subject) WHERE exported_at IS NULL;
REVOKE ALL ON app.ai_data_samples FROM PUBLIC, app_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.ai_data_samples TO platform_rw;

-- withdrawal from the station API: removes the donor's (or one worker's) pool rows not yet exported, returns the files
CREATE OR REPLACE FUNCTION app.ai_data_withdraw(p_tenant uuid, p_user uuid DEFAULT NULL) RETURNS SETOF text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  IF current_setting('app.tenant_id', true) IS DISTINCT FROM p_tenant::text THEN
    RAISE EXCEPTION 'only the station itself can withdraw its data';
  END IF;
  IF p_user IS NULL THEN
    RETURN QUERY DELETE FROM app.ai_data_samples WHERE donor = app.ai_data_donor(p_tenant) AND exported_at IS NULL RETURNING storage_path;
  ELSE
    RETURN QUERY DELETE FROM app.ai_data_samples WHERE subject = app.ai_data_subject(p_tenant, p_user) AND exported_at IS NULL RETURNING storage_path;
  END IF;
END $$;
REVOKE ALL ON FUNCTION app.ai_data_withdraw(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_data_withdraw(uuid, uuid) TO app_rw;

-- stations whose donation is on (for the collection run)
CREATE OR REPLACE FUNCTION app.platform_ai_donors() RETURNS TABLE (tenant_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE t record;
BEGIN
  FOR t IN SELECT x.id FROM app.tenants x WHERE x.status NOT IN ('deleted') LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    RETURN QUERY SELECT c.tenant_id FROM app.ai_consents c WHERE c.data_donation;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
REVOKE ALL ON FUNCTION app.platform_ai_donors() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.platform_ai_donors() TO platform_rw;

-- grants
GRANT SELECT, INSERT, UPDATE ON app.face_data_consents TO app_rw;
GRANT SELECT, INSERT, DELETE ON app.face_data_staging TO app_rw;
GRANT SELECT, DELETE ON app.face_data_staging TO platform_rw;
GRANT SELECT (tenant_id, data_donation, donation_text_version) ON app.ai_consents TO platform_rw;
GRANT SELECT (plate_key, predicted, ran_on, donated_at) ON app.plate_training_samples TO platform_rw;
GRANT UPDATE (donated_at) ON app.plate_training_samples TO platform_rw;

-- company permission
INSERT INTO app.platform_permissions (code, category, description) VALUES
  ('ai.data', 'AI', 'Review, collect and download the anonymised AI training-data pool')
ON CONFLICT (code) DO UPDATE SET category = EXCLUDED.category, description = EXCLUDED.description;
INSERT INTO app.platform_role_permissions (role_id, permission_code)
SELECT r.id, 'ai.data' FROM app.platform_roles r WHERE r.name IN ('Super Admin', 'Engineering')
ON CONFLICT DO NOTHING;

-- station erasure also clears its staging rows, consents and not-yet-exported donations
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
  DELETE FROM app.ai_data_samples        WHERE donor = app.ai_data_donor(p_tenant) AND exported_at IS NULL;
  DELETE FROM app.face_data_staging      WHERE tenant_id = p_tenant;
  DELETE FROM app.face_data_consents     WHERE tenant_id = p_tenant;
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
