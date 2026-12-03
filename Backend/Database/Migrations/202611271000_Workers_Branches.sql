-- 202611271000_Workers_Branches.sql - Phase 2 (weeks 3-6): owner set-up (S3), branches + geofence (S4 / BR-01..04),
-- worker lifecycle (W1-W7) and face enrolment (W4). Every table is tenant-owned: ENABLE + FORCE RLS.
-- Personal data marked ENC is encrypted with the station key (Crypto_Service) - the database never sees it in clear.

-- --------------------------------------------------------------------------------- station set-up (S3)
CREATE TABLE IF NOT EXISTS app.station_settings (
  tenant_id          uuid PRIMARY KEY REFERENCES app.tenants(id),
  profile            jsonb NOT NULL DEFAULT '{}',   -- arabic name, phone, address, governorate, working days
  tax                jsonb NOT NULL DEFAULT '{"enabled": false, "ratePct": 0}',   -- Kuwait: no VAT today
  setup_completed_at timestamptz,
  version            int NOT NULL DEFAULT 0,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  updated_by         uuid
);
SELECT app.enable_tenant_rls('app.station_settings');

-- ---------------------------------------------------------------------------------- branches (S4)
CREATE TABLE IF NOT EXISTS app.branches (
  id                uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id         uuid NOT NULL REFERENCES app.tenants(id),
  name              text NOT NULL CHECK (length(name) BETWEEN 2 AND 80),
  address           text,
  phone             text,
  geo_center_lat    numeric(9,6) CHECK (geo_center_lat BETWEEN -90 AND 90),
  geo_center_lng    numeric(9,6) CHECK (geo_center_lng BETWEEN -180 AND 180),
  geofence_radius_m int NOT NULL DEFAULT 100 CHECK (geofence_radius_m BETWEEN 30 AND 1000),
  geofence_polygon  jsonb,                                  -- optional [[lat,lng],...] 3-50 points, validated by the API
  opening_hours     jsonb,
  receipt_prefix    text CHECK (receipt_prefix ~ '^[A-Z0-9-]{2,10}$'),
  is_active         boolean NOT NULL DEFAULT true,
  version           int NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, receipt_prefix)
);
SELECT app.enable_tenant_rls('app.branches');
REVOKE DELETE ON app.branches FROM app_rw;                -- branches are deactivated, never deleted (history)

-- ------------------------------------------------------------------------------- workers (W1-W7)
-- One profile per staff account (users row). Owners have no profile and use no seat.
CREATE TABLE IF NOT EXISTS app.worker_profiles (
  tenant_id              uuid NOT NULL REFERENCES app.tenants(id),
  user_id                uuid NOT NULL,
  employee_code          text NOT NULL CHECK (employee_code ~ '^[A-Z0-9-]{2,20}$'),
  full_name_en           text NOT NULL CHECK (length(full_name_en) BETWEEN 2 AND 120),
  full_name_ar           text,
  photo_uri              text,
  national_id            bytea,          -- ENC (owner / accountant only)
  birth_date             date,
  gender                 text CHECK (gender IN ('m','f')),
  nationality            text CHECK (nationality ~ '^[A-Z]{2}$'),
  mobile                 bytea,          -- ENC (also on users.phone_e164 for SMS codes)
  mobile_hash            text,           -- keyed hash: exact phone search
  whatsapp               bytea,          -- ENC
  emergency_contact      bytea,          -- ENC (json: name, phone, relation)
  job_title              text,
  skills                 text[] NOT NULL DEFAULT '{}',
  employment_type        text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time','part_time','contract')),
  hire_date              date,
  end_date               date,
  primary_branch_id      uuid,
  assigned_hours_per_day numeric(4,2) NOT NULL DEFAULT 8 CHECK (assigned_hours_per_day BETWEEN 1 AND 16),
  pay_base               numeric(12,3) CHECK (pay_base >= 0),        -- KWD, 3 decimals (owner / accountant only)
  pay_hourly             numeric(12,3) CHECK (pay_hourly >= 0),
  commission_pct         numeric(5,2) CHECK (commission_pct BETWEEN 0 AND 100),
  deactivation_reason    text,
  anonymized_at          timestamptz,
  version                int NOT NULL DEFAULT 0,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  UNIQUE (tenant_id, employee_code),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, primary_branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.worker_profiles');
CREATE INDEX IF NOT EXISTS worker_profiles_name ON app.worker_profiles (tenant_id, full_name_en);
CREATE INDEX IF NOT EXISTS worker_profiles_mobile ON app.worker_profiles (tenant_id, mobile_hash) WHERE mobile_hash IS NOT NULL;
REVOKE DELETE ON app.worker_profiles FROM app_rw;         -- anonymise, never delete (history keeps its references)

CREATE TABLE IF NOT EXISTS app.worker_branches (
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  user_id    uuid NOT NULL,
  branch_id  uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  PRIMARY KEY (tenant_id, user_id, branch_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.worker_profiles (tenant_id, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.worker_branches');
CREATE INDEX IF NOT EXISTS worker_branches_branch ON app.worker_branches (tenant_id, branch_id);

CREATE TABLE IF NOT EXISTS app.worker_schedules (
  id         uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  user_id    uuid NOT NULL,
  weekday    smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),     -- 0 = Sunday
  start_time time NOT NULL,
  end_time   time NOT NULL CHECK (end_time > start_time),
  valid_from date NOT NULL DEFAULT current_date,
  valid_to   date,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.worker_profiles (tenant_id, user_id)
);
SELECT app.enable_tenant_rls('app.worker_schedules');
CREATE INDEX IF NOT EXISTS worker_schedules_user ON app.worker_schedules (tenant_id, user_id, weekday);

-- -------------------------------------------------------------------------------- face (W4, PRV-01)
-- Written consent first; only the template (embedding) is kept, encrypted with the station key. Frames are never stored.
CREATE TABLE IF NOT EXISTS app.face_consents (
  id           uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  user_id      uuid NOT NULL,
  text_version text NOT NULL,
  method       text NOT NULL CHECK (method IN ('in_app_signature','paper_form')),
  recorded_by  uuid NOT NULL,
  at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.face_consents');
REVOKE UPDATE, DELETE ON app.face_consents FROM app_rw;

CREATE TABLE IF NOT EXISTS app.face_templates (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  user_id       uuid NOT NULL,
  embedding     bytea NOT NULL,            -- ENC: float32 vector; emptied when revoked / purged
  dims          int NOT NULL CHECK (dims IN (128, 256, 512)),
  engine        text NOT NULL,             -- 'fake-1' until the real face model ships
  model_version text NOT NULL,
  quality_score real NOT NULL CHECK (quality_score BETWEEN 0 AND 1),
  frames        int NOT NULL CHECK (frames BETWEEN 3 AND 5),
  consent_id    uuid NOT NULL,
  enrolled_by   uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoke_reason text,
  delete_after  timestamptz,               -- deactivation: template bytes are purged after 30 days
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, consent_id) REFERENCES app.face_consents (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.face_templates');
CREATE UNIQUE INDEX IF NOT EXISTS face_templates_one_active ON app.face_templates (tenant_id, user_id) WHERE revoked_at IS NULL;
REVOKE DELETE ON app.face_templates FROM app_rw;

-- ------------------------------------------------------------------------------------ retention
CREATE OR REPLACE FUNCTION app.purge_expired_security_rows() RETURNS TABLE (idempotency int, outbox int, resets int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  DELETE FROM app.idempotency_keys WHERE expires_at < now();
  GET DIAGNOSTICS idempotency = ROW_COUNT;
  DELETE FROM app.outbox WHERE status = 'done' AND done_at < now() - interval '7 days';
  GET DIAGNOSTICS outbox = ROW_COUNT;
  DELETE FROM app.password_resets WHERE created_at < now() - interval '7 days';
  GET DIAGNOSTICS resets = ROW_COUNT;
  -- face templates of deactivated workers: bytes removed 30 days later (row kept as history)
  UPDATE app.face_templates SET embedding = '\x'::bytea, revoked_at = coalesce(revoked_at, now()), revoke_reason = coalesce(revoke_reason, 'deactivated')
   WHERE delete_after < now() AND length(embedding) > 0;
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs       WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads      WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox           WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets  WHERE tenant_id = p_tenant;
  DELETE FROM app.face_templates   WHERE tenant_id = p_tenant;
  DELETE FROM app.face_consents    WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_schedules WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_branches  WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_profiles  WHERE tenant_id = p_tenant;
  DELETE FROM app.branches         WHERE tenant_id = p_tenant;
  DELETE FROM app.station_settings WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_keys      WHERE tenant_id = p_tenant;   -- crypto-shredding
  PERFORM set_config('app.erasing_tenant', '', true);
END $$;
REVOKE ALL ON FUNCTION app.erase_station_security_rows(uuid) FROM PUBLIC, app_rw, platform_rw;

-- the admin API never reads station staff data
REVOKE ALL ON app.station_settings, app.branches, app.worker_profiles, app.worker_branches, app.worker_schedules,
              app.face_consents, app.face_templates FROM platform_rw;
