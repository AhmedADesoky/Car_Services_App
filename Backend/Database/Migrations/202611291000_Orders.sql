-- 202611291000_Orders.sql - Phase 4 (weeks 9-14): orders
--   orders: one station-wide running number per station ("<branch prefix>-<n>"), state machine
--           open -> in_progress -> ready -> closed (checkout, phase 5); any active state -> cancelled
--   order_items: price + tax SNAPSHOT at the moment the line is added (later price changes never touch it),
--                one assignee, own timer (start / pause / done, worked seconds kept across pauses)
--   order_part_outcomes: what was done to which part of the car (2D map, follow-ups) - append only
--   order_events: timeline (who did what, when) - append only
-- Money in FILS (bigint). A car can have only ONE active order at a time (unique partial index).

CREATE TABLE IF NOT EXISTS app.order_counters (
  tenant_id uuid PRIMARY KEY REFERENCES app.tenants(id),
  last_no   int NOT NULL DEFAULT 1000
);
SELECT app.enable_tenant_rls('app.order_counters');
REVOKE DELETE ON app.order_counters FROM app_rw;

CREATE TABLE IF NOT EXISTS app.orders (
  id              uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id),
  branch_id       uuid NOT NULL,
  number          text NOT NULL CHECK (number ~ '^[A-Z0-9-]{1,10}-[0-9]{4,9}$'),   -- see 202611291100
  vehicle_id      uuid NOT NULL,
  customer_id     uuid,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','ready','closed','cancelled')),
  problem         text CHECK (length(problem) <= 2000),
  mileage         int CHECK (mileage BETWEEN 0 AND 5000000),
  lead_user_id    uuid,                                  -- main assignee shown on the order card
  plate_scan_id   uuid,                                  -- the scan that opened it (scan -> order time, phase 4 gate)
  subtotal_fils   bigint NOT NULL DEFAULT 0 CHECK (subtotal_fils >= 0),
  tax_fils        bigint NOT NULL DEFAULT 0 CHECK (tax_fils >= 0),
  total_fils      bigint NOT NULL DEFAULT 0 CHECK (total_fils >= 0),
  opened_at       timestamptz NOT NULL DEFAULT now(),
  started_at      timestamptz,
  ready_at        timestamptz,
  closed_at       timestamptz,
  cancelled_at    timestamptz,
  cancel_reason   text CHECK (length(cancel_reason) <= 300),
  created_by      uuid NOT NULL,
  version         int NOT NULL DEFAULT 0,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES app.branches (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES app.vehicles (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_user_id) REFERENCES app.users (tenant_id, id),
  FOREIGN KEY (tenant_id, plate_scan_id) REFERENCES app.plate_scans (tenant_id, id),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL),
  CHECK (status <> 'closed' OR closed_at IS NOT NULL)
);
SELECT app.enable_tenant_rls('app.orders');
CREATE UNIQUE INDEX IF NOT EXISTS orders_one_active_per_vehicle ON app.orders (tenant_id, vehicle_id) WHERE status IN ('open','in_progress','ready');
CREATE INDEX IF NOT EXISTS orders_board ON app.orders (tenant_id, branch_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS orders_active ON app.orders (tenant_id, status, opened_at DESC) WHERE status IN ('open','in_progress','ready');
CREATE INDEX IF NOT EXISTS orders_vehicle ON app.orders (tenant_id, vehicle_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS orders_customer ON app.orders (tenant_id, customer_id, opened_at DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS orders_scan ON app.orders (tenant_id, plate_scan_id) WHERE plate_scan_id IS NOT NULL;
REVOKE DELETE ON app.orders FROM app_rw;                   -- cancelled, never deleted

CREATE TABLE IF NOT EXISTS app.order_items (
  id               uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id        uuid NOT NULL REFERENCES app.tenants(id),
  order_id         uuid NOT NULL,
  service_id       uuid NOT NULL,
  name_en          text NOT NULL,                        -- snapshot: renaming the service later does not change old orders
  name_ar          text,
  qty              int NOT NULL DEFAULT 1 CHECK (qty BETWEEN 1 AND 99),
  unit_price_fils  bigint NOT NULL CHECK (unit_price_fils >= 0),
  price_source     text NOT NULL CHECK (price_source IN ('branch','general')),
  tax_code         text NOT NULL,
  tax_rate_pct     numeric(5,2) NOT NULL DEFAULT 0,
  tax_fils         bigint NOT NULL DEFAULT 0 CHECK (tax_fils >= 0),
  line_total_fils  bigint NOT NULL CHECK (line_total_fils >= 0),   -- unit * qty (tax separate)
  part_ids         text[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','working','done','skipped','removed')),
  assignee_user_id uuid,
  running_since    timestamptz,                          -- timer running since (NULL = paused / not started)
  worked_seconds   int NOT NULL DEFAULT 0 CHECK (worked_seconds >= 0),
  started_at       timestamptz,
  done_at          timestamptz,
  note             text CHECK (length(note) <= 1000),
  added_by         uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  version          int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES app.services (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_user_id) REFERENCES app.users (tenant_id, id),
  CHECK (status <> 'working' OR running_since IS NOT NULL),
  CHECK (status = 'working' OR running_since IS NULL)
);
SELECT app.enable_tenant_rls('app.order_items');
CREATE INDEX IF NOT EXISTS order_items_order ON app.order_items (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS order_items_assignee ON app.order_items (tenant_id, assignee_user_id, created_at DESC) WHERE assignee_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS order_items_service ON app.order_items (tenant_id, service_id);
REVOKE DELETE ON app.order_items FROM app_rw;              -- "removed", never deleted

CREATE TABLE IF NOT EXISTS app.order_part_outcomes (
  id            uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id),
  order_id      uuid NOT NULL,
  order_item_id uuid NOT NULL,
  vehicle_id    uuid NOT NULL,
  part          text NOT NULL CHECK (part IN ('fb','hood','eng','roof','dfl','drl','dfr','drr','trunk','rb','wfl','wfr','wrl','wrr')),
  outcome       text NOT NULL CHECK (outcome IN ('checked','repaired','replaced','attention')),
  note          text CHECK (length(note) <= 300),
  user_id       uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders (tenant_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES app.order_items (tenant_id, id),
  FOREIGN KEY (tenant_id, vehicle_id) REFERENCES app.vehicles (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.order_part_outcomes');
CREATE INDEX IF NOT EXISTS order_part_outcomes_vehicle ON app.order_part_outcomes (tenant_id, vehicle_id, part, created_at DESC);
CREATE INDEX IF NOT EXISTS order_part_outcomes_order ON app.order_part_outcomes (tenant_id, order_id);
CREATE INDEX IF NOT EXISTS order_part_outcomes_item ON app.order_part_outcomes (tenant_id, order_item_id);
REVOKE UPDATE, DELETE ON app.order_part_outcomes FROM app_rw;

CREATE TABLE IF NOT EXISTS app.order_events (
  id         uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id),
  order_id   uuid NOT NULL,
  item_id    uuid,
  kind       text NOT NULL CHECK (kind ~ '^[a-z_]{3,30}$'),
  user_id    uuid NOT NULL,
  details    jsonb NOT NULL DEFAULT '{}',
  at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES app.orders (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.order_events');
CREATE INDEX IF NOT EXISTS order_events_order ON app.order_events (tenant_id, order_id, at);
REVOKE UPDATE, DELETE ON app.order_events FROM app_rw;

-- the admin API never reads station business data
REVOKE ALL ON app.order_counters, app.orders, app.order_items, app.order_part_outcomes, app.order_events FROM platform_rw;

-- ------------------------------------------------------------------------------------- erase helper
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs          WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads         WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox              WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys    WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets     WHERE tenant_id = p_tenant;
  DELETE FROM app.order_events        WHERE tenant_id = p_tenant;
  DELETE FROM app.order_part_outcomes WHERE tenant_id = p_tenant;
  DELETE FROM app.order_items         WHERE tenant_id = p_tenant;
  DELETE FROM app.orders              WHERE tenant_id = p_tenant;
  DELETE FROM app.order_counters      WHERE tenant_id = p_tenant;
  DELETE FROM app.plate_scans         WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicle_ownerships  WHERE tenant_id = p_tenant;
  DELETE FROM app.vehicles            WHERE tenant_id = p_tenant;
  DELETE FROM app.customers           WHERE tenant_id = p_tenant;
  DELETE FROM app.service_prices      WHERE tenant_id = p_tenant;
  DELETE FROM app.services            WHERE tenant_id = p_tenant;
  DELETE FROM app.service_categories  WHERE tenant_id = p_tenant;
  DELETE FROM app.tax_rates           WHERE tenant_id = p_tenant;
  DELETE FROM app.face_templates      WHERE tenant_id = p_tenant;
  DELETE FROM app.face_consents       WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_schedules    WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_branches     WHERE tenant_id = p_tenant;
  DELETE FROM app.worker_profiles     WHERE tenant_id = p_tenant;
  DELETE FROM app.branches            WHERE tenant_id = p_tenant;
  DELETE FROM app.station_settings    WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_usage        WHERE tenant_id = p_tenant;
  DELETE FROM app.tenant_keys         WHERE tenant_id = p_tenant;
  PERFORM set_config('app.erasing_tenant', '', true);
END $$;
REVOKE ALL ON FUNCTION app.erase_station_security_rows(uuid) FROM PUBLIC, app_rw, platform_rw;
