-- 202612191000_Order_Times_Billing.sql
--   1. Car in / car out: the first plate scan opens the order (car in), a second scan of the same car when the work is
--      done records the car out. The repair time is started_at -> ready_at (already stored).
--   2. Time at the station: an hourly price set by the owner. It is billed as an order line of a hidden system service
--      ("Time at the station"), so the receipt, tax, journal and reports treat it like any other line.
--   3. Subscriptions: invoices for a plan (+ features), payments through a payment gateway's hosted page (card data
--      never reaches us), the paid period (paid_until) and renewal reminders.

-- ------------------------------------------------------------------------------------------ 1. car in / out
ALTER TABLE app.orders ADD COLUMN IF NOT EXISTS car_in_at timestamptz;
ALTER TABLE app.orders ADD COLUMN IF NOT EXISTS car_out_at timestamptz;
ALTER TABLE app.orders ADD COLUMN IF NOT EXISTS exit_scan_id uuid;
UPDATE app.orders o SET car_in_at = coalesce((SELECT s.created_at FROM app.plate_scans s WHERE s.id = o.plate_scan_id), o.opened_at)
 WHERE car_in_at IS NULL;
ALTER TABLE app.orders ALTER COLUMN car_in_at SET DEFAULT now();
ALTER TABLE app.orders ALTER COLUMN car_in_at SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE app.orders ADD CONSTRAINT orders_exit_scan_fk FOREIGN KEY (tenant_id, exit_scan_id) REFERENCES app.plate_scans (tenant_id, id);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE app.orders DROP CONSTRAINT IF EXISTS orders_car_out_after_in;
ALTER TABLE app.orders ADD CONSTRAINT orders_car_out_after_in CHECK (car_out_at IS NULL OR car_out_at >= car_in_at);

-- ------------------------------------------------------------------------------------------ 2. time at the station
-- system services are created by the API, kept retired (never offered in the service picker) and marked here
ALTER TABLE app.services ADD COLUMN IF NOT EXISTS system_kind text;
ALTER TABLE app.services DROP CONSTRAINT IF EXISTS services_system_kind_check;
ALTER TABLE app.services ADD CONSTRAINT services_system_kind_check CHECK (system_kind IS NULL OR system_kind IN ('stay_time'));
CREATE UNIQUE INDEX IF NOT EXISTS services_system_kind ON app.services (tenant_id, system_kind) WHERE system_kind IS NOT NULL;

ALTER TABLE app.order_items ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'service';
ALTER TABLE app.order_items DROP CONSTRAINT IF EXISTS order_items_kind_check;
ALTER TABLE app.order_items ADD CONSTRAINT order_items_kind_check CHECK (kind IN ('service', 'stay_time'));
ALTER TABLE app.order_items ADD COLUMN IF NOT EXISTS stay_minutes int CHECK (stay_minutes IS NULL OR stay_minutes >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS order_items_one_stay ON app.order_items (order_id) WHERE kind = 'stay_time' AND status <> 'removed';

-- ------------------------------------------------------------------------------------------ 3. subscriptions
ALTER TABLE app.tenants ADD COLUMN IF NOT EXISTS paid_until timestamptz;
ALTER TABLE app.tenants ADD COLUMN IF NOT EXISTS billing_grace_days int NOT NULL DEFAULT 7;
ALTER TABLE app.tenants ADD COLUMN IF NOT EXISTS billing_reminders int[] NOT NULL DEFAULT '{}';
ALTER TABLE app.tenants DROP CONSTRAINT IF EXISTS tenants_billing_grace_days_check;
ALTER TABLE app.tenants ADD CONSTRAINT tenants_billing_grace_days_check CHECK (billing_grace_days BETWEEN 0 AND 30);
CREATE INDEX IF NOT EXISTS tenants_paid_until ON app.tenants (paid_until) WHERE paid_until IS NOT NULL;
GRANT SELECT (paid_until, billing_grace_days) ON app.tenants TO app_rw;
GRANT SELECT (paid_until, billing_grace_days, billing_reminders), UPDATE (paid_until, billing_grace_days, billing_reminders) ON app.tenants TO platform_rw;

-- company invoice numbers: gap-free per year (WST-2026-000001), one counter row per year
CREATE TABLE IF NOT EXISTS app.billing_counters (
  year    int PRIMARY KEY,
  last_no int NOT NULL DEFAULT 0
);
REVOKE ALL ON app.billing_counters FROM app_rw, platform_rw;

CREATE TABLE IF NOT EXISTS app.billing_invoices (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  number        text NOT NULL UNIQUE CHECK (number ~ '^WST-[0-9]{4}-[0-9]{6}$'),
  kind          text NOT NULL CHECK (kind IN ('subscribe', 'renewal', 'change')),
  plan_code     text NOT NULL,
  features      text[] NOT NULL DEFAULT '{}',
  lines         jsonb NOT NULL,                        -- [{code, nameEn, nameAr, amountFils}]
  amount_fils   bigint NOT NULL CHECK (amount_fils > 0),
  currency      text NOT NULL DEFAULT 'KWD' CHECK (currency = 'KWD'),
  period_start  timestamptz NOT NULL,
  period_end    timestamptz NOT NULL CHECK (period_end > period_start),
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'void', 'expired')),
  due_at        timestamptz NOT NULL,
  created_by    uuid,                                  -- the owner, or NULL for a renewal created by the company scheduler
  created_at    timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz,
  paid_method   text,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
SELECT app.enable_tenant_rls('app.billing_invoices');
CREATE INDEX IF NOT EXISTS billing_invoices_tenant ON app.billing_invoices (tenant_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS billing_invoices_one_renewal ON app.billing_invoices (tenant_id, period_start) WHERE kind = 'renewal' AND status IN ('open', 'paid');

CREATE TABLE IF NOT EXISTS app.billing_payments (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  invoice_id    uuid NOT NULL,
  provider      text NOT NULL CHECK (provider IN ('test', 'tap')),
  provider_ref  text UNIQUE,                           -- the gateway's charge id
  status        text NOT NULL DEFAULT 'initiated' CHECK (status IN ('initiated', 'captured', 'failed')),
  amount_fils   bigint NOT NULL CHECK (amount_fils > 0),
  method        text,                                  -- KNET / VISA / MASTERCARD ... as the gateway reports it
  card_brand    text,
  card_last4    text CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),   -- never more than the last 4 digits
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES app.billing_invoices (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.billing_payments');
CREATE INDEX IF NOT EXISTS billing_payments_invoice ON app.billing_payments (tenant_id, invoice_id, created_at DESC);

GRANT SELECT, INSERT ON app.billing_invoices, app.billing_payments TO app_rw;
GRANT UPDATE (status, paid_at, paid_method) ON app.billing_invoices TO app_rw;
GRANT UPDATE (provider_ref, status, method, card_brand, card_last4, updated_at) ON app.billing_payments TO app_rw;
GRANT SELECT, INSERT, UPDATE ON app.billing_invoices, app.billing_payments TO platform_rw;
REVOKE DELETE ON app.billing_invoices, app.billing_payments FROM app_rw, platform_rw;

-- next invoice number (gap-free: the counter row stays locked until the caller's transaction ends)
CREATE OR REPLACE FUNCTION app.next_billing_number()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
DECLARE
  y int := extract(year FROM now() AT TIME ZONE 'Asia/Kuwait')::int;
  n int;
BEGIN
  INSERT INTO app.billing_counters (year, last_no) VALUES (y, 1)
  ON CONFLICT (year) DO UPDATE SET last_no = app.billing_counters.last_no + 1
  RETURNING last_no INTO n;
  RETURN 'WST-' || y::text || '-' || lpad(n::text, 6, '0');
END $$;
REVOKE ALL ON FUNCTION app.next_billing_number() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.next_billing_number() TO app_rw, platform_rw;

-- A PAID invoice switches the station in the current tenant context to its plan + features and extends paid_until.
-- The station API role cannot update app.tenants directly: this is the only way, and only for a paid invoice of
-- this station.
CREATE OR REPLACE FUNCTION app.apply_paid_invoice(p_invoice uuid)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
DECLARE
  tid uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  inv app.billing_invoices%ROWTYPE;
  pid uuid;
BEGIN
  IF tid IS NULL THEN RAISE EXCEPTION 'apply_paid_invoice: no tenant context'; END IF;
  SELECT * INTO inv FROM app.billing_invoices WHERE id = p_invoice AND tenant_id = tid;
  IF NOT FOUND THEN RAISE EXCEPTION 'apply_paid_invoice: invoice not found'; END IF;
  IF inv.status <> 'paid' THEN RAISE EXCEPTION 'apply_paid_invoice: invoice is not paid'; END IF;
  SELECT id INTO pid FROM app.plans WHERE code = inv.plan_code;
  IF pid IS NULL THEN RAISE EXCEPTION 'apply_paid_invoice: unknown plan'; END IF;
  UPDATE app.tenants
     SET plan_id = pid, features = inv.features,
         status = CASE WHEN status IN ('trial', 'active') THEN 'active' ELSE status END,
         paid_until = greatest(coalesce(paid_until, inv.period_end), inv.period_end),
         billing_reminders = '{}',
         trial_ended_at = CASE WHEN status = 'trial' THEN now() ELSE trial_ended_at END,
         trial_outcome = CASE WHEN status = 'trial' THEN 'paid' ELSE trial_outcome END
   WHERE id = tid;
  RETURN (SELECT paid_until FROM app.tenants WHERE id = tid);
END $$;
REVOKE ALL ON FUNCTION app.apply_paid_invoice(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.apply_paid_invoice(uuid) TO app_rw;

-- The owner picks the Free plan in the app: no payment, features = the Free plan's included features.
CREATE OR REPLACE FUNCTION app.switch_to_free_plan()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, extensions, pg_temp AS $$
DECLARE
  tid uuid := nullif(current_setting('app.tenant_id', true), '')::uuid;
  fp app.plans%ROWTYPE;
BEGIN
  IF tid IS NULL THEN RAISE EXCEPTION 'switch_to_free_plan: no tenant context'; END IF;
  SELECT * INTO fp FROM app.plans WHERE code = 'free';
  IF NOT FOUND THEN RAISE EXCEPTION 'switch_to_free_plan: no free plan'; END IF;
  UPDATE app.tenants
     SET plan_id = fp.id, features = fp.included_features,
         status = CASE WHEN status IN ('trial', 'active') THEN 'active' ELSE status END,
         paid_until = NULL, billing_reminders = '{}',
         trial_ended_at = CASE WHEN status = 'trial' THEN now() ELSE trial_ended_at END,
         trial_outcome = CASE WHEN status = 'trial' THEN 'free' ELSE trial_outcome END
   WHERE id = tid;
END $$;
REVOKE ALL ON FUNCTION app.switch_to_free_plan() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.switch_to_free_plan() TO app_rw;

-- station erasure keeps working: billing rows go with the station (same function as 202612111400 plus the 2 billing tables)
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.billing_payments       WHERE tenant_id = p_tenant;
  DELETE FROM app.billing_invoices       WHERE tenant_id = p_tenant;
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
