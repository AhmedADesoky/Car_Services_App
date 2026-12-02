-- A person may have no account. Account linkage and profile lifecycle are managed separately.
CREATE TYPE app.worker_employment_type AS ENUM ('full_time', 'part_time', 'contract');

CREATE TABLE app.worker_profiles (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  user_id uuid,
  employee_code text NOT NULL CHECK (btrim(employee_code) <> ''),
  full_name_ar text NOT NULL CHECK (btrim(full_name_ar) <> ''),
  full_name_en text NOT NULL CHECK (btrim(full_name_en) <> ''),
  photo_uri text CHECK (
    starts_with(photo_uri, 'tenants/' || tenant_id::text || '/')
    AND length(photo_uri) > length('tenants/' || tenant_id::text || '/')
  ),
  national_id bytea,
  birth_date date CHECK (isfinite(birth_date)),
  gender text,
  nationality text,
  mobile_e164 bytea,
  mobile_hash text,
  whatsapp_e164 bytea,
  whatsapp_hash text,
  emergency_contact bytea,
  job_title text,
  skills text[],
  employment_type app.worker_employment_type NOT NULL,
  hire_date date CHECK (isfinite(hire_date)),
  end_date date CHECK (isfinite(end_date) AND end_date >= hire_date),
  primary_branch_id uuid,
  assigned_hours_per_day numeric(4,2),
  pay_base numeric,
  pay_hourly numeric,
  commission_pct numeric,
  status app.user_status NOT NULL,
  deactivation_reason text,
  anonymized_at timestamptz CHECK (isfinite(anonymized_at)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, employee_code),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users(tenant_id, id),
  FOREIGN KEY (tenant_id, primary_branch_id) REFERENCES app.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users(tenant_id, id)
);

COMMENT ON COLUMN app.worker_profiles.national_id IS 'Ciphertext only. The approved Crypto_Service must populate this column.';
COMMENT ON COLUMN app.worker_profiles.mobile_e164 IS 'Ciphertext only. The approved Crypto_Service must populate this column.';
COMMENT ON COLUMN app.worker_profiles.whatsapp_e164 IS 'Ciphertext only. The approved Crypto_Service must populate this column.';
COMMENT ON COLUMN app.worker_profiles.emergency_contact IS 'Ciphertext only. The approved Crypto_Service must populate the encrypted contact JSON.';
SELECT app.enable_tenant_rls('app.worker_profiles');

-- Shifts in this foundation stay within one local day. Both ranges are half-open, and NULL
-- valid_to is unbounded. Weekday mapping and overnight shifts require a scheduling contract.
CREATE TABLE app.worker_schedules (
  id uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  worker_id uuid NOT NULL,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_time time without time zone NOT NULL,
  end_time time without time zone NOT NULL CHECK (end_time > start_time),
  valid_from date NOT NULL CHECK (isfinite(valid_from)),
  valid_to date CHECK (isfinite(valid_to) AND valid_to > valid_from),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, worker_id) REFERENCES app.worker_profiles(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES app.users(tenant_id, id),
  EXCLUDE USING gist (
    tenant_id extensions.gist_uuid_ops WITH =,
    worker_id extensions.gist_uuid_ops WITH =,
    weekday extensions.gist_int2_ops WITH =,
    daterange(valid_from, valid_to, '[)') WITH &&,
    numrange(EXTRACT(EPOCH FROM start_time), EXTRACT(EPOCH FROM end_time), '[)') WITH &&
  )
);

CREATE INDEX worker_schedules_by_worker ON app.worker_schedules (tenant_id, worker_id, weekday, valid_from);
SELECT app.enable_tenant_rls('app.worker_schedules');

-- Runtime access awaits the approved encryption, accounts, and worker write controls.
REVOKE ALL ON TABLE app.worker_profiles, app.worker_schedules
  FROM PUBLIC, app_rw, platform_rw, usage_rw, app_metrics_reader, anon, authenticated;
