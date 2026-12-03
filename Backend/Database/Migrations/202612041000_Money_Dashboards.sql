-- 202612041000_Money_Dashboards.sql - Phase 7 (weeks 21-24): journal, cash drawer close, dashboards, reports
--   * Double-entry journal (ACC-01..05). Every receipt, refund, drawer difference and correction posts ONE balanced entry
--     (a deferred trigger checks sum(debit) = sum(credit) at commit). UNIQUE (tenant, source_type, source_id): a replay never
--     posts twice. Entries and lines are append-only; a mistake is fixed with a reversing entry (+ a new one), with a reason.
--   * Period lock: a closed month (never the current one) takes no new posting -> PERIOD_LOCKED.
--   * Cash drawer close (S11): one per branch and business day. Expected cash = opening float + cash sales - cash refunds;
--     after the close, that branch takes no more payments / refunds dated that day (DRAWER_CLOSED).
--   * daily_sales / daily_service_sales: kept up to date in the same transaction as the receipt or refund, so dashboards
--     read a year of one station from a few hundred rows (phase 7 gate: dashboard p95 < 800 ms with 1 year of data).
-- Money in FILS (bigint).

CREATE TABLE IF NOT EXISTS app.ledger_accounts (
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  code       text NOT NULL CHECK (code ~ '^[0-9]{4}$'),
  name_en    text NOT NULL,
  name_ar    text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('asset','liability','equity','revenue','contra_revenue','expense')),
  is_system  boolean NOT NULL DEFAULT true,
  PRIMARY KEY (tenant_id, code)
);
SELECT app.enable_tenant_rls('app.ledger_accounts');
REVOKE DELETE ON app.ledger_accounts FROM app_rw;

CREATE TABLE IF NOT EXISTS app.journal_entries (
  id           uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  branch_id    uuid,
  entry_date   date NOT NULL,                                -- station-local business date
  source_type  text NOT NULL CHECK (source_type IN ('receipt','refund','drawer','correction','opening')),
  source_id    uuid NOT NULL,
  memo         text NOT NULL CHECK (length(memo) BETWEEN 1 AND 300),
  status       text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','confirmed')),
  reverses_id  uuid,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid,
  confirmed_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_type, source_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES app.journal_entries (tenant_id, id),
  CHECK (status = 'posted' OR confirmed_at IS NOT NULL)
);
SELECT app.enable_tenant_rls('app.journal_entries');
CREATE INDEX IF NOT EXISTS journal_by_date ON app.journal_entries (tenant_id, entry_date DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS journal_one_reversal ON app.journal_entries (tenant_id, reverses_id) WHERE reverses_id IS NOT NULL;
REVOKE UPDATE, DELETE ON app.journal_entries FROM app_rw;
GRANT UPDATE (status, confirmed_by, confirmed_at) ON app.journal_entries TO app_rw;   -- confirm only

CREATE TABLE IF NOT EXISTS app.journal_lines (
  id           uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  entry_id     uuid NOT NULL,
  account_code text NOT NULL,
  debit_fils   bigint NOT NULL DEFAULT 0 CHECK (debit_fils >= 0),
  credit_fils  bigint NOT NULL DEFAULT 0 CHECK (credit_fils >= 0),
  CHECK ((debit_fils > 0) <> (credit_fils > 0)),             -- exactly one side
  FOREIGN KEY (tenant_id, entry_id) REFERENCES app.journal_entries (tenant_id, id),
  FOREIGN KEY (tenant_id, account_code) REFERENCES app.ledger_accounts (tenant_id, code)
);
SELECT app.enable_tenant_rls('app.journal_lines');
CREATE INDEX IF NOT EXISTS journal_lines_entry ON app.journal_lines (tenant_id, entry_id);
CREATE INDEX IF NOT EXISTS journal_lines_account ON app.journal_lines (tenant_id, account_code);
REVOKE UPDATE, DELETE ON app.journal_lines FROM app_rw;

-- balanced at commit (deferred), at least two lines
CREATE OR REPLACE FUNCTION app.journal_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint; n int;
BEGIN
  SELECT coalesce(sum(debit_fils), 0), coalesce(sum(credit_fils), 0), count(*) INTO d, c, n
    FROM app.journal_lines WHERE tenant_id = NEW.tenant_id AND entry_id = NEW.entry_id;
  IF d <> c OR n < 2 THEN
    RAISE EXCEPTION 'JOURNAL_UNBALANCED entry % debit % credit % lines %', NEW.entry_id, d, c, n USING ERRCODE = 'P0001';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS journal_lines_balanced ON app.journal_lines;
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON app.journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.journal_balanced();

CREATE TABLE IF NOT EXISTS app.period_locks (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  period    text NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  locked_by uuid NOT NULL,
  locked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, period)
);
SELECT app.enable_tenant_rls('app.period_locks');
REVOKE UPDATE, DELETE ON app.period_locks FROM app_rw;

CREATE OR REPLACE FUNCTION app.journal_period_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.period_locks WHERE tenant_id = NEW.tenant_id AND period = to_char(NEW.entry_date, 'YYYY-MM')) THEN
    RAISE EXCEPTION 'PERIOD_LOCKED %', to_char(NEW.entry_date, 'YYYY-MM') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS journal_entries_period ON app.journal_entries;
CREATE TRIGGER journal_entries_period BEFORE INSERT ON app.journal_entries FOR EACH ROW EXECUTE FUNCTION app.journal_period_open();

-- ------------------------------------------------------------------------------------- cash drawer (S11)
CREATE TABLE IF NOT EXISTS app.drawer_closes (
  id                 uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id          uuid NOT NULL REFERENCES app.tenants(id),
  branch_id          uuid NOT NULL,
  business_date      date NOT NULL,
  opening_float_fils bigint NOT NULL CHECK (opening_float_fils >= 0),
  cash_sales_fils    bigint NOT NULL CHECK (cash_sales_fils >= 0),
  cash_refunds_fils  bigint NOT NULL CHECK (cash_refunds_fils >= 0),
  expected_fils      bigint NOT NULL,
  counted_fils       bigint NOT NULL CHECK (counted_fils >= 0),
  difference_fils    bigint NOT NULL,
  knet_fils          bigint NOT NULL DEFAULT 0,
  card_fils          bigint NOT NULL DEFAULT 0,
  left_fils          bigint NOT NULL DEFAULT 0 CHECK (left_fils >= 0 AND left_fils <= counted_fils),   -- float kept for tomorrow
  receipts           int NOT NULL DEFAULT 0,
  counts             jsonb,                                  -- optional denomination count
  note               text CHECK (length(note) <= 300),
  closed_by          uuid NOT NULL,
  closed_at          timestamptz NOT NULL DEFAULT now(),
  journal_entry_id   uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, branch_id, business_date),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  CHECK (expected_fils = opening_float_fils + cash_sales_fils - cash_refunds_fils),
  CHECK (difference_fils = counted_fils - expected_fils)
);
SELECT app.enable_tenant_rls('app.drawer_closes');
CREATE INDEX IF NOT EXISTS drawer_closes_recent ON app.drawer_closes (tenant_id, branch_id, business_date DESC);
REVOKE UPDATE, DELETE ON app.drawer_closes FROM app_rw;

-- after the close, the branch takes no more money dated that business day (checked in the database, so no path skips it;
-- the close locks the branch's receipt + refund counter rows, which every checkout / refund also locks, so nothing slips in)
CREATE OR REPLACE FUNCTION app.drawer_open_for_money() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE b uuid; d date;
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    SELECT r.branch_id INTO b FROM app.receipts r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.receipt_id;
  ELSE
    b := NEW.branch_id;
  END IF;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO d FROM app.tenants t WHERE t.id = NEW.tenant_id;
  IF EXISTS (SELECT 1 FROM app.drawer_closes c WHERE c.tenant_id = NEW.tenant_id AND c.branch_id = b AND c.business_date = d) THEN
    RAISE EXCEPTION 'DRAWER_CLOSED %', d USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS payments_drawer_open ON app.payments;
CREATE TRIGGER payments_drawer_open BEFORE INSERT ON app.payments FOR EACH ROW EXECUTE FUNCTION app.drawer_open_for_money();
DROP TRIGGER IF EXISTS refunds_drawer_open ON app.refunds;
CREATE TRIGGER refunds_drawer_open BEFORE INSERT ON app.refunds FOR EACH ROW EXECUTE FUNCTION app.drawer_open_for_money();

-- ------------------------------------------------------------------------------------- daily aggregates
CREATE TABLE IF NOT EXISTS app.daily_sales (
  tenant_id         uuid NOT NULL REFERENCES app.tenants(id),
  branch_id         uuid NOT NULL,
  day               date NOT NULL,
  receipts          int NOT NULL DEFAULT 0,
  gross_fils        bigint NOT NULL DEFAULT 0,               -- receipt totals (tax included)
  tax_fils          bigint NOT NULL DEFAULT 0,
  cash_fils         bigint NOT NULL DEFAULT 0,
  knet_fils         bigint NOT NULL DEFAULT 0,
  card_fils         bigint NOT NULL DEFAULT 0,
  refunds           int NOT NULL DEFAULT 0,
  refunds_fils      bigint NOT NULL DEFAULT 0,
  cash_refunds_fils bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, branch_id, day),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.daily_sales');
CREATE INDEX IF NOT EXISTS daily_sales_day ON app.daily_sales (tenant_id, day);
REVOKE DELETE ON app.daily_sales FROM app_rw;

CREATE TABLE IF NOT EXISTS app.daily_service_sales (
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  branch_id    uuid NOT NULL,
  day          date NOT NULL,
  service_id   uuid NOT NULL,
  qty          int NOT NULL DEFAULT 0,
  revenue_fils bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, branch_id, day, service_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.daily_service_sales');
CREATE INDEX IF NOT EXISTS daily_service_sales_day ON app.daily_service_sales (tenant_id, day);
REVOKE DELETE ON app.daily_service_sales FROM app_rw;

REVOKE ALL ON app.ledger_accounts, app.journal_entries, app.journal_lines, app.period_locks, app.drawer_closes,
              app.daily_sales, app.daily_service_sales FROM platform_rw;

-- ------------------------------------------------------------------------------------- permissions
INSERT INTO app.permissions (code, description) VALUES
  ('accounting.manage', 'Confirm journal entries, corrections, lock months'),
  ('cash.close', 'Close the cash drawer')
ON CONFLICT (code) DO NOTHING;
INSERT INTO app.role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, p.code
  FROM app.roles r JOIN (VALUES ('owner','accounting.manage'), ('owner','cash.close'), ('accountant','accounting.manage'),
                                ('accountant','cash.close'), ('branch_manager','cash.close')) AS p(role, code) ON p.role = r.name
 WHERE r.is_system
ON CONFLICT DO NOTHING;

-- ------------------------------------------------------------------------------------- backfill (existing receipts)
INSERT INTO app.ledger_accounts (tenant_id, code, name_en, name_ar, kind)
SELECT t.id, a.code, a.en, a.ar, a.kind FROM app.tenants t,
  (VALUES ('1000','Cash','النقدية','asset'), ('1010','KNET & card clearing','تسويات كي نت والبطاقات','asset'),
          ('2100','Tax payable','ضريبة مستحقة','liability'), ('4000','Service revenue','إيراد الخدمات','revenue'),
          ('4900','Refunds','المرتجعات','contra_revenue'), ('6900','Cash over / short','عجز وزيادة النقدية','expense')) AS a(code, en, ar, kind)
ON CONFLICT DO NOTHING;

INSERT INTO app.daily_sales (tenant_id, branch_id, day, receipts, gross_fils, tax_fils, cash_fils, knet_fils, card_fils)
SELECT r.tenant_id, r.branch_id, (r.issued_at AT TIME ZONE t.time_zone)::date, count(*), sum(r.total_fils), sum(r.tax_fils),
       coalesce(sum((SELECT sum(amount_fils) FROM app.payments p WHERE p.tenant_id = r.tenant_id AND p.receipt_id = r.id AND p.method = 'cash')), 0),
       coalesce(sum((SELECT sum(amount_fils) FROM app.payments p WHERE p.tenant_id = r.tenant_id AND p.receipt_id = r.id AND p.method = 'knet')), 0),
       coalesce(sum((SELECT sum(amount_fils) FROM app.payments p WHERE p.tenant_id = r.tenant_id AND p.receipt_id = r.id AND p.method = 'card')), 0)
  FROM app.receipts r JOIN app.tenants t ON t.id = r.tenant_id
 GROUP BY 1, 2, 3
ON CONFLICT DO NOTHING;
UPDATE app.daily_sales d SET refunds = x.n, refunds_fils = x.s, cash_refunds_fils = x.c
  FROM (SELECT f.tenant_id, f.branch_id, (f.created_at AT TIME ZONE t.time_zone)::date AS day, count(*) AS n, sum(f.amount_fils) AS s,
               coalesce(sum(f.amount_fils) FILTER (WHERE f.method = 'cash'), 0) AS c
          FROM app.refunds f JOIN app.tenants t ON t.id = f.tenant_id GROUP BY 1, 2, 3) x
 WHERE d.tenant_id = x.tenant_id AND d.branch_id = x.branch_id AND d.day = x.day;

INSERT INTO app.daily_service_sales (tenant_id, branch_id, day, service_id, qty, revenue_fils)
SELECT r.tenant_id, r.branch_id, (r.issued_at AT TIME ZONE t.time_zone)::date, i.service_id, sum(i.qty), sum(i.line_total_fils)
  FROM app.receipts r JOIN app.tenants t ON t.id = r.tenant_id
  JOIN app.order_items i ON i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.status NOT IN ('removed','skipped')
 GROUP BY 1, 2, 3, 4
ON CONFLICT DO NOTHING;

-- journal for receipts already issued (the same rule as Ledger_Service.postReceipt)
WITH e AS (
  INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo, created_by, created_at)
  SELECT r.tenant_id, r.branch_id, (r.issued_at AT TIME ZONE t.time_zone)::date, 'receipt', r.id, 'Receipt ' || r.number, r.issued_by, r.issued_at
    FROM app.receipts r JOIN app.tenants t ON t.id = r.tenant_id
  ON CONFLICT DO NOTHING RETURNING tenant_id, id, source_id)
INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils)
SELECT e.tenant_id, e.id, l.code, l.d, l.c FROM e JOIN app.receipts r ON r.id = e.source_id
  CROSS JOIN LATERAL (VALUES
    ('1000', (SELECT coalesce(sum(amount_fils), 0) FROM app.payments p WHERE p.receipt_id = r.id AND p.method = 'cash'), 0::bigint),
    ('1010', (SELECT coalesce(sum(amount_fils), 0) FROM app.payments p WHERE p.receipt_id = r.id AND p.method <> 'cash'), 0::bigint),
    ('4000', 0::bigint, r.total_fils - r.tax_fils),
    ('2100', 0::bigint, r.tax_fils)) AS l(code, d, c)
 WHERE l.d > 0 OR l.c > 0;

WITH e AS (
  INSERT INTO app.journal_entries (tenant_id, branch_id, entry_date, source_type, source_id, memo, created_by, created_at)
  SELECT f.tenant_id, f.branch_id, (f.created_at AT TIME ZONE t.time_zone)::date, 'refund', f.id, 'Refund ' || f.number, f.refunded_by, f.created_at
    FROM app.refunds f JOIN app.tenants t ON t.id = f.tenant_id
  ON CONFLICT DO NOTHING RETURNING tenant_id, id, source_id)
INSERT INTO app.journal_lines (tenant_id, entry_id, account_code, debit_fils, credit_fils)
SELECT e.tenant_id, e.id, l.code, l.d, l.c FROM e JOIN app.refunds f ON f.id = e.source_id JOIN app.receipts r ON r.id = f.receipt_id
  CROSS JOIN LATERAL (SELECT CASE WHEN r.total_fils = 0 THEN 0 ELSE round(f.amount_fils::numeric * r.tax_fils / r.total_fils)::bigint END AS tx) k
  CROSS JOIN LATERAL (VALUES
    ('4900', f.amount_fils - k.tx, 0::bigint),
    ('2100', k.tx, 0::bigint),
    (CASE WHEN f.method = 'cash' THEN '1000' ELSE '1010' END, 0::bigint, f.amount_fils)) AS l(code, d, c)
 WHERE l.d > 0 OR l.c > 0;

-- ------------------------------------------------------------------------------------- erase helper (adds phase 7 tables)
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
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
