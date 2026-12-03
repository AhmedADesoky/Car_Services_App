-- 202612031000_Attendance.sql - Phase 6 (weeks 17-21): check-in / check-out with face + liveness + geofence + device
-- integrity (ATT-01..11), location pings, attendance board, corrections and the manual fallback.
-- Every table is tenant-owned (ENABLE + FORCE RLS). Locations are encrypted with the station key (ENC, PRV-02): the
-- database never sees a worker's coordinates in clear. Camera frames are never stored anywhere.

-- ------------------------------------------------------------------------- station attendance policy
ALTER TABLE app.station_settings ADD COLUMN IF NOT EXISTS attendance jsonb NOT NULL DEFAULT
  '{"lateGraceMinutes": 5, "earlyGraceMinutes": 5, "maxAccuracyM": 100, "autoCloseHours": 16, "pingMinutes": 10}';

-- ------------------------------------------------------------------------- challenges (one per check-in try)
-- A random head-turn direction bound to one user + device, valid 60 s, usable once. Only the nonce's hash is kept.
CREATE TABLE IF NOT EXISTS app.attendance_challenges (
  id          uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  user_id     uuid NOT NULL,
  device_id   uuid NOT NULL,
  nonce_hash  text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('in','out')),
  direction   text NOT NULL CHECK (direction IN ('left','right')),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, nonce_hash),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.attendance_challenges');
CREATE INDEX IF NOT EXISTS attendance_challenges_user ON app.attendance_challenges (tenant_id, user_id, created_at DESC);
REVOKE DELETE ON app.attendance_challenges FROM app_rw;

-- ------------------------------------------------------------------------- records (one per worker per shift)
CREATE TABLE IF NOT EXISTS app.attendance_records (
  id                 uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES app.tenants(id),
  user_id            uuid NOT NULL,
  branch_id          uuid NOT NULL,
  work_date          date NOT NULL,                       -- station local date (Asia/Kuwait) of the check-in
  check_in_at        timestamptz NOT NULL,
  check_out_at       timestamptz CHECK (check_out_at IS NULL OR check_out_at >= check_in_at),
  method_in          text NOT NULL CHECK (method_in IN ('face','manual')),
  method_out         text CHECK (method_out IN ('face','manual','auto')),
  scheduled_start    time,
  scheduled_end      time,
  late_minutes       int NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
  early_minutes      int NOT NULL DEFAULT 0 CHECK (early_minutes >= 0),
  minutes_worked     int CHECK (minutes_worked >= 0),
  minutes_outside    int NOT NULL DEFAULT 0 CHECK (minutes_outside >= 0),
  status             text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','auto_closed')),
  version            int NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.attendance_records');
CREATE UNIQUE INDEX IF NOT EXISTS attendance_records_one_open ON app.attendance_records (tenant_id, user_id) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS attendance_records_day ON app.attendance_records (tenant_id, work_date, branch_id);
CREATE INDEX IF NOT EXISTS attendance_records_user ON app.attendance_records (tenant_id, user_id, work_date DESC);
REVOKE DELETE ON app.attendance_records FROM app_rw;

-- Time columns are not updatable (spec 4.3). Check-out may set check_out_at once (NULL -> value); anything else needs
-- a correction, which the API marks with SET LOCAL app.attendance_correction = 'on' in the same transaction and records
-- in attendance_corrections + the station audit log.
CREATE OR REPLACE FUNCTION app.attendance_times_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('app.attendance_correction', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  IF NEW.check_in_at IS DISTINCT FROM OLD.check_in_at OR NEW.work_date IS DISTINCT FROM OLD.work_date
     OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.method_in IS DISTINCT FROM OLD.method_in THEN
    RAISE EXCEPTION 'attendance check-in time can only change through a correction' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.check_out_at IS NOT NULL AND NEW.check_out_at IS DISTINCT FROM OLD.check_out_at THEN
    RAISE EXCEPTION 'attendance check-out time can only change through a correction' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS attendance_times_guard ON app.attendance_records;
CREATE TRIGGER attendance_times_guard BEFORE UPDATE ON app.attendance_records FOR EACH ROW EXECUTE FUNCTION app.attendance_times_guard();

-- ------------------------------------------------------------------------- attempts (every try, append-only)
CREATE TABLE IF NOT EXISTS app.attendance_attempts (
  id                uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id         uuid NOT NULL REFERENCES app.tenants(id),
  user_id           uuid NOT NULL,
  device_id         uuid,
  challenge_id      uuid,
  kind              text NOT NULL CHECK (kind IN ('in','out')),
  method            text NOT NULL CHECK (method IN ('face','manual')),
  branch_id         uuid,
  location          bytea,                 -- ENC json {lat, lng}
  accuracy_m        real,
  mock_location     boolean,
  integrity         text NOT NULL DEFAULT 'unverified' CHECK (integrity IN ('ok','unverified','failed')),
  inside_geofence   boolean,
  distance_m        real,
  face_score        real,
  spoof_score       real,
  liveness_outcome  text,
  challenge_passed  boolean,
  face_model        text,
  liveness_model    text,
  result            text NOT NULL CHECK (result IN ('accepted','retry','rejected')),
  reason            text,
  record_id         uuid,
  manual_by         uuid,
  ms                int,
  at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, record_id) REFERENCES app.attendance_records (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.attendance_attempts');
CREATE INDEX IF NOT EXISTS attendance_attempts_user ON app.attendance_attempts (tenant_id, user_id, at DESC);
REVOKE UPDATE, DELETE ON app.attendance_attempts FROM app_rw;

-- ------------------------------------------------------------------------- location pings (raw 90 days, PRV-02)
-- Sent by the app every few minutes ONLY while a record is open (during the shift).
CREATE TABLE IF NOT EXISTS app.location_pings (
  id          uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  record_id   uuid NOT NULL,
  at          timestamptz NOT NULL,
  location    bytea NOT NULL,              -- ENC json {lat, lng}
  accuracy_m  real,
  inside      boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, record_id, at),
  FOREIGN KEY (tenant_id, record_id) REFERENCES app.attendance_records (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.location_pings');
REVOKE UPDATE, DELETE ON app.location_pings FROM app_rw;

-- ------------------------------------------------------------------------- corrections (append-only)
CREATE TABLE IF NOT EXISTS app.attendance_corrections (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  record_id     uuid NOT NULL,
  field         text NOT NULL CHECK (field IN ('check_in_at','check_out_at')),
  old_value     timestamptz,
  new_value     timestamptz NOT NULL,
  reason        text NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  corrected_by  uuid NOT NULL,
  at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, record_id) REFERENCES app.attendance_records (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.attendance_corrections');
CREATE INDEX IF NOT EXISTS attendance_corrections_record ON app.attendance_corrections (tenant_id, record_id, at);
REVOKE UPDATE, DELETE ON app.attendance_corrections FROM app_rw;

-- ------------------------------------------------------------------------- retention
-- Raw pings 90 days (PRV-02); used / expired challenges after 7 days. Runs with the outbox relay's daily purge.
CREATE OR REPLACE FUNCTION app.purge_attendance_rows() RETURNS TABLE (pings int, challenges int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  DELETE FROM app.location_pings WHERE at < now() - interval '90 days';
  GET DIAGNOSTICS pings = ROW_COUNT;
  DELETE FROM app.attendance_challenges WHERE expires_at < now() - interval '7 days';
  GET DIAGNOSTICS challenges = ROW_COUNT;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION app.purge_attendance_rows() FROM PUBLIC, platform_rw;
GRANT EXECUTE ON FUNCTION app.purge_attendance_rows() TO app_rw;

-- ------------------------------------------------------------------------- erase helper: + attendance (before users)
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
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

-- the admin API never reads station attendance
REVOKE ALL ON app.attendance_challenges, app.attendance_records, app.attendance_attempts, app.location_pings,
              app.attendance_corrections FROM platform_rw;
