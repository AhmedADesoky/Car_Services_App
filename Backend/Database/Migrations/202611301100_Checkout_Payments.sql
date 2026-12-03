-- 202611301100_Checkout_Payments.sql - Phase 5 (weeks 14-17): checkout, receipts, payments, refunds
--   Receipt and refund numbers are GAP-FREE per branch and year: the counter row is locked and bumped inside the same
--   transaction that writes the receipt, so a failed checkout rolls the number back too (no holes, no duplicates).
--   Receipts, payments and refunds are append-only for the API role (a mistake is corrected with a refund, audited).
--   Money in FILS (bigint). Card / KNET: only the terminal's approval reference is kept - never a card number.

CREATE TABLE IF NOT EXISTS app.document_counters (
  tenant_id uuid NOT NULL REFERENCES app.tenants(id),
  branch_id uuid NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('receipt','refund')),
  year      int NOT NULL CHECK (year BETWEEN 2020 AND 2200),
  last_no   int NOT NULL DEFAULT 0 CHECK (last_no >= 0),
  PRIMARY KEY (tenant_id, branch_id, kind, year),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.document_counters');
REVOKE DELETE ON app.document_counters FROM app_rw;

CREATE TABLE IF NOT EXISTS app.receipts (
  id              uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id),
  branch_id       uuid NOT NULL,
  order_id        uuid NOT NULL,
  number          text NOT NULL CHECK (number ~ '^[A-Z0-9-]{1,10}-[0-9]{4}-[0-9]{6}$'),
  year            int NOT NULL,
  seq             int NOT NULL CHECK (seq >= 1),
  customer_id     uuid,
  lines           jsonb NOT NULL,                     -- snapshot: name, qty, unit, line total, tax (never recomputed)
  subtotal_fils   bigint NOT NULL CHECK (subtotal_fils >= 0),
  tax_fils        bigint NOT NULL CHECK (tax_fils >= 0),
  total_fils      bigint NOT NULL CHECK (total_fils >= 0),
  paid_fils       bigint NOT NULL CHECK (paid_fils = total_fils),
  change_fils     bigint NOT NULL DEFAULT 0 CHECK (change_fils >= 0),
  currency        text NOT NULL DEFAULT 'KWD' CHECK (currency = 'KWD'),
  whatsapp_queued boolean NOT NULL DEFAULT false,
  issued_by       uuid NOT NULL,
  issued_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, branch_id, year, seq),
  UNIQUE (tenant_id, order_id),                       -- one receipt per order
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.receipts');
CREATE INDEX IF NOT EXISTS receipts_recent ON app.receipts (tenant_id, issued_at DESC);
CREATE INDEX IF NOT EXISTS receipts_customer ON app.receipts (tenant_id, customer_id) WHERE customer_id IS NOT NULL;
REVOKE UPDATE, DELETE ON app.receipts FROM app_rw;

CREATE TABLE IF NOT EXISTS app.payments (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  receipt_id    uuid NOT NULL,
  method        text NOT NULL CHECK (method IN ('cash','knet','card')),
  amount_fils   bigint NOT NULL CHECK (amount_fils > 0),
  tendered_fils bigint CHECK (tendered_fils IS NULL OR tendered_fils >= amount_fils),
  reference     text CHECK (reference ~ '^[A-Za-z0-9-]{3,40}$'),
  received_by   uuid NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES app.receipts (tenant_id, id),
  CHECK (method = 'cash' OR reference IS NOT NULL),
  CHECK (method = 'cash' OR tendered_fils IS NULL)
);
SELECT app.enable_tenant_rls('app.payments');
CREATE INDEX IF NOT EXISTS payments_receipt ON app.payments (tenant_id, receipt_id);
CREATE INDEX IF NOT EXISTS payments_day ON app.payments (tenant_id, received_at DESC);
REVOKE UPDATE, DELETE ON app.payments FROM app_rw;

CREATE TABLE IF NOT EXISTS app.refunds (
  id           uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  receipt_id   uuid NOT NULL,
  branch_id    uuid NOT NULL,
  number       text NOT NULL CHECK (number ~ '^R-[A-Z0-9-]{1,10}-[0-9]{4}-[0-9]{6}$'),
  year         int NOT NULL,
  seq          int NOT NULL CHECK (seq >= 1),
  method       text NOT NULL CHECK (method IN ('cash','knet','card')),
  amount_fils  bigint NOT NULL CHECK (amount_fils > 0),
  reason       text NOT NULL CHECK (length(reason) BETWEEN 3 AND 300),
  reference    text CHECK (reference ~ '^[A-Za-z0-9-]{3,40}$'),
  refunded_by  uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, branch_id, year, seq),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES app.receipts (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.refunds');
CREATE INDEX IF NOT EXISTS refunds_receipt ON app.refunds (tenant_id, receipt_id);
REVOKE UPDATE, DELETE ON app.refunds FROM app_rw;

REVOKE ALL ON app.document_counters, app.receipts, app.payments, app.refunds FROM platform_rw;

-- ------------------------------------------------------------------------------------- erase helper
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs             WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads            WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox                 WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys       WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets        WHERE tenant_id = p_tenant;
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
