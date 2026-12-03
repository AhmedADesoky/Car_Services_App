-- 202611281000_Catalog_Customers_Vehicles.sql - Phase 3 (weeks 6-9)
--   catalog: categories, services, price history per branch (no two prices ever overlap), versioned tax rates
--   customers: phone encrypted with the station key + keyed hashes (full number / last 4) - search never needs plain text
--   vehicles: Kuwaiti plate key "CODE-NUMBER" unique per station, ownership history, plate scan log
-- Money is stored in FILS (1 KWD = 1000 fils) as bigint: no rounding, 3 decimals exactly.
CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;

-- ------------------------------------------------------------------------------------------ catalog
CREATE TABLE IF NOT EXISTS app.service_categories (
  id         uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  name_en    text NOT NULL CHECK (length(name_en) BETWEEN 2 AND 60),
  name_ar    text,
  sort       int NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name_en)
);
SELECT app.enable_tenant_rls('app.service_categories');

CREATE TABLE IF NOT EXISTS app.services (
  id           uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  code         text NOT NULL CHECK (code ~ '^[A-Z0-9-]{2,20}$'),
  category_id  uuid,
  name_en      text NOT NULL CHECK (length(name_en) BETWEEN 2 AND 80),
  name_ar      text,
  description  text,
  duration_min int NOT NULL DEFAULT 30 CHECK (duration_min BETWEEN 1 AND 1440),
  tax_code     text NOT NULL DEFAULT 'standard' CHECK (tax_code ~ '^[a-z_]{2,20}$'),
  part_ids     text[] NOT NULL DEFAULT '{}',          -- 2D car map parts this service works on (fb, hood, eng ...)
  retired_at   timestamptz,                           -- hidden from new orders, kept in history
  version      int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.service_categories (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.services');
CREATE UNIQUE INDEX IF NOT EXISTS services_name_active ON app.services (tenant_id, lower(name_en)) WHERE retired_at IS NULL;
REVOKE DELETE ON app.services FROM app_rw;

-- A price is valid from effective_from until effective_to (NULL = open). The exclusion constraint makes it
-- IMPOSSIBLE for two prices of the same service (and branch, or the general price) to overlap in time.
CREATE TABLE IF NOT EXISTS app.service_prices (
  id             uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants(id),
  service_id     uuid NOT NULL,
  branch_id      uuid,                                -- NULL = general price; a branch price overrides it
  price_fils     bigint NOT NULL CHECK (price_fils BETWEEN 0 AND 100000000),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to   timestamptz,
  set_by         uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CONSTRAINT service_prices_no_overlap EXCLUDE USING gist (
    tenant_id WITH =, service_id WITH =,
    (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    tstzrange(effective_from, coalesce(effective_to, 'infinity'::timestamptz)) WITH &&)
);
SELECT app.enable_tenant_rls('app.service_prices');
REVOKE DELETE ON app.service_prices FROM app_rw;          -- history: a price is closed, never deleted

CREATE TABLE IF NOT EXISTS app.tax_rates (
  id             uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants(id),
  tax_code       text NOT NULL CHECK (tax_code ~ '^[a-z_]{2,20}$'),
  rate_pct       numeric(5,2) NOT NULL CHECK (rate_pct BETWEEN 0 AND 100),
  effective_from timestamptz NOT NULL DEFAULT now(),
  effective_to   timestamptz,
  set_by         uuid,
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  UNIQUE (tenant_id, id),
  CONSTRAINT tax_rates_no_overlap EXCLUDE USING gist (
    tenant_id WITH =, tax_code WITH =, tstzrange(effective_from, coalesce(effective_to, 'infinity'::timestamptz)) WITH &&)
);
SELECT app.enable_tenant_rls('app.tax_rates');
REVOKE DELETE ON app.tax_rates FROM app_rw;

-- ---------------------------------------------------------------------------------------- customers
CREATE TABLE IF NOT EXISTS app.customers (
  id               uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES app.tenants(id),
  name             text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_normalized  text NOT NULL,                     -- lower case, Arabic letter forms unified: name search
  phone_e164       bytea,                             -- ENC (station key)
  phone_hash       text,                              -- keyed hash of the full number: exact search, duplicates
  phone_last4_hash text,                              -- keyed hash of the last 4 digits: "last 4" search
  preferred_locale text NOT NULL DEFAULT 'ar' CHECK (preferred_locale IN ('ar','en')),
  whatsapp_opt_in  boolean NOT NULL DEFAULT false,
  opt_in_at        timestamptz,
  opt_in_by        uuid,
  notes            text,
  merged_into_id   uuid,
  anonymized_at    timestamptz,
  version          int NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, merged_into_id) REFERENCES app.customers (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.customers');
CREATE UNIQUE INDEX IF NOT EXISTS customers_phone_unique ON app.customers (tenant_id, phone_hash)
  WHERE phone_hash IS NOT NULL AND merged_into_id IS NULL AND anonymized_at IS NULL;
CREATE INDEX IF NOT EXISTS customers_last4 ON app.customers (tenant_id, phone_last4_hash) WHERE phone_last4_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS customers_name_trgm ON app.customers USING gin (name_normalized extensions.gin_trgm_ops);
CREATE INDEX IF NOT EXISTS customers_name_prefix ON app.customers (tenant_id, name_normalized text_pattern_ops);
REVOKE DELETE ON app.customers FROM app_rw;              -- merge / anonymise, never delete (history)

-- ----------------------------------------------------------------------------------------- vehicles
CREATE TABLE IF NOT EXISTS app.vehicles (
  id                  uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id           uuid NOT NULL REFERENCES app.tenants(id),
  plate_key           text NOT NULL CHECK (plate_key ~ '^[1-9][0-9]?-[0-9]{1,5}$'),   -- Kuwaiti "CODE-NUMBER"
  plate_country       text NOT NULL DEFAULT 'KW' CHECK (plate_country ~ '^[A-Z]{2}$'),
  plate_type          text NOT NULL DEFAULT 'private' CHECK (plate_type IN ('private','taxi','commercial_transport','government','other')),
  make                text,
  model               text,
  year                int CHECK (year BETWEEN 1950 AND 2100),
  color               text,
  body_type           text CHECK (body_type IN ('sedan','suv','hatchback','pickup','van','coupe','other')),
  vin                 text CHECK (vin ~ '^[A-HJ-NPR-Z0-9]{11,17}$'),
  current_customer_id uuid,
  last_mileage        int CHECK (last_mileage >= 0),
  notes               text,
  version             int NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, plate_country, plate_key),      -- GATE: one car per plate in a station
  FOREIGN KEY (tenant_id, current_customer_id) REFERENCES app.customers (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.vehicles');
CREATE INDEX IF NOT EXISTS vehicles_plate_prefix ON app.vehicles (tenant_id, plate_key text_pattern_ops);
CREATE INDEX IF NOT EXISTS vehicles_customer ON app.vehicles (tenant_id, current_customer_id);
REVOKE DELETE ON app.vehicles FROM app_rw;

CREATE TABLE IF NOT EXISTS app.vehicle_ownerships (
  id          uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  vehicle_id  uuid NOT NULL,
  customer_id uuid NOT NULL,
  from_at     timestamptz NOT NULL DEFAULT now(),
  to_at       timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES app.vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.vehicle_ownerships');
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_ownerships_open ON app.vehicle_ownerships (tenant_id, vehicle_id) WHERE to_at IS NULL;
REVOKE DELETE ON app.vehicle_ownerships FROM app_rw;

-- Every scan (device AI, server AI or typed by hand). No image is kept here.
CREATE TABLE IF NOT EXISTS app.plate_scans (
  id             uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants(id),
  user_id        uuid NOT NULL,
  device_id      uuid,
  branch_id      uuid,
  predicted_text text,
  final_key      text NOT NULL,
  confidence     real CHECK (confidence BETWEEN 0 AND 1),
  model_version  text,
  ran_on         text NOT NULL CHECK (ran_on IN ('device','server','manual')),
  was_corrected  boolean NOT NULL DEFAULT false,
  vehicle_id     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.plate_scans');
CREATE INDEX IF NOT EXISTS plate_scans_recent ON app.plate_scans (tenant_id, created_at DESC);
REVOKE UPDATE, DELETE ON app.plate_scans FROM app_rw;

-- Monthly plate-scan quota (plan limit plate_scans_month). tenant_usage is company data the API role cannot touch
-- (0004), so this SECURITY DEFINER function does the one allowed thing: count a scan of the CURRENT station.
CREATE OR REPLACE FUNCTION app.consume_plate_scan() RETURNS TABLE (used int, scan_limit int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
DECLARE t uuid := app.current_tenant_id();
BEGIN
  IF t IS NULL THEN RAISE EXCEPTION 'no station context'; END IF;
  SELECT nullif(p.limits ->> 'plate_scans_month', 'null')::int INTO scan_limit FROM app.tenants x JOIN app.plans p ON p.id = x.plan_id WHERE x.id = t;
  INSERT INTO app.tenant_usage (tenant_id, period, plate_scans) VALUES (t, date_trunc('month', now())::date, 1)
  ON CONFLICT (tenant_id, period) DO UPDATE SET plate_scans = app.tenant_usage.plate_scans + 1
  RETURNING app.tenant_usage.plate_scans INTO used;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION app.consume_plate_scan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.consume_plate_scan() TO app_rw;

-- ------------------------------------------------------------------------------------- erase helper
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs         WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads        WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox             WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys   WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets    WHERE tenant_id = p_tenant;
  DELETE FROM app.plate_scans        WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicle_ownerships WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicles           WHERE tenant_id = p_tenant;
  DELETE FROM app.customers          WHERE tenant_id = p_tenant;
  DELETE FROM app.service_prices     WHERE tenant_id = p_tenant;
  DELETE FROM app.services           WHERE tenant_id = p_tenant;
  DELETE FROM app.service_categories WHERE tenant_id = p_tenant;
  DELETE FROM app.tax_rates          WHERE tenant_id = p_tenant;
  DELETE FROM app.face_templates     WHERE tenant_id = p_tenant;
  DELETE FROM app.face_consents      WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_schedules   WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_branches    WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_profiles    WHERE tenant_id = p_tenant;
  DELETE FROM app.branches           WHERE tenant_id = p_tenant;
  DELETE FROM app.station_settings   WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_usage       WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_keys        WHERE tenant_id = p_tenant;
  PERFORM set_config('app.erasing_tenant', '', true);
END $$;
REVOKE ALL ON FUNCTION app.erase_station_security_rows(uuid) FROM PUBLIC, app_rw, platform_rw;

-- the admin API never reads station business data
REVOKE ALL ON app.service_categories, app.services, app.service_prices, app.tax_rates, app.customers, app.vehicles,
              app.vehicle_ownerships, app.plate_scans FROM platform_rw;
