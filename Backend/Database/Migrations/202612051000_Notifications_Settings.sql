-- Phase 8: in-app notifications + push tokens, station preferences, support access grants, cashier role.

-- ---------------------------------------------------------------------------------- notifications (S5)
CREATE TABLE IF NOT EXISTS app.notifications (
  id          uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  user_id     uuid NOT NULL,
  kind        text NOT NULL CHECK (kind ~ '^[a-z_]+(\.[a-z_]+)+$'),
  title_en    text NOT NULL CHECK (length(title_en) <= 200),
  title_ar    text NOT NULL CHECK (length(title_ar) <= 200),
  data        jsonb NOT NULL DEFAULT '{}',            -- ids only (orderId, branchId...), never personal data
  dedupe_key  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, dedupe_key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.notifications');
CREATE INDEX IF NOT EXISTS notifications_inbox ON app.notifications (tenant_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread ON app.notifications (tenant_id, user_id) WHERE read_at IS NULL;
REVOKE DELETE ON app.notifications FROM app_rw;

CREATE TABLE IF NOT EXISTS app.push_tokens (
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id),
  device_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  platform    text NOT NULL CHECK (platform IN ('android','ios')),
  token       text NOT NULL CHECK (length(token) BETWEEN 20 AND 4096),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, device_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app.users (tenant_id, id)
);
SELECT app.enable_tenant_rls('app.push_tokens');
CREATE INDEX IF NOT EXISTS push_tokens_user ON app.push_tokens (tenant_id, user_id);

-- ---------------------------------------------------------------------------------- settings (S6)
ALTER TABLE app.station_settings ADD COLUMN IF NOT EXISTS preferences jsonb NOT NULL DEFAULT '{}';

-- ---------------------------------------------------------------------------------- support access (S9)
CREATE TABLE IF NOT EXISTS app.support_grants (
  id             uuid PRIMARY KEY DEFAULT app.uuidv7(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants(id),
  granted_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  read_only      boolean NOT NULL DEFAULT true,
  include_money  boolean NOT NULL DEFAULT false,
  revoked_at     timestamptz,
  revoked_by     uuid,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES app.users (tenant_id, id),
  CHECK (expires_at > created_at AND expires_at <= created_at + interval '24 hours')
);
SELECT app.enable_tenant_rls('app.support_grants');
CREATE INDEX IF NOT EXISTS support_grants_active ON app.support_grants (tenant_id, expires_at DESC) WHERE revoked_at IS NULL;
REVOKE DELETE ON app.support_grants FROM app_rw;

-- ---------------------------------------------------------------------------------- cashier role (built in)
DO $$
DECLARE t record; r uuid;
BEGIN
  FOR t IN SELECT id FROM app.tenants LOOP
    PERFORM set_config('app.tenant_id', t.id::text, true);
    SELECT id INTO r FROM app.roles WHERE tenant_id = t.id AND is_system AND name = 'cashier';
    IF r IS NULL THEN
      INSERT INTO app.roles (tenant_id, name, is_system) VALUES (t.id, 'cashier', true) RETURNING id INTO r;
      INSERT INTO app.role_permissions (tenant_id, role_id, permission_code)
      SELECT t.id, r, p FROM unnest(ARRAY['attendance.checkin','orders.view','customers.view','customers.create',
                                          'payments.record','payments.view','cash.close']) p
       WHERE EXISTS (SELECT 1 FROM app.permissions WHERE code = p);
    END IF;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- ---------------------------------------------------------------------------------- erasure covers the new tables
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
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
