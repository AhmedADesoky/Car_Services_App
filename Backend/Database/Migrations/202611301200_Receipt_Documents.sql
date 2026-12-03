-- 202611301200_Receipt_Documents.sql - Phase 5: receipt PDF (CHK-03)
-- The PDF is rendered after the receipt commits (outbox topic receipt.render) in the customer's language and stored in
-- the private bucket under tenants/<station>/receipts/<year>/<number>.pdf. Receipts stay immutable; this table only
-- records where the rendered copy is.
CREATE TABLE IF NOT EXISTS app.receipt_documents (
  receipt_id   uuid PRIMARY KEY,
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id),
  locale       text NOT NULL CHECK (locale IN ('ar','en')),
  storage_path text NOT NULL CHECK (storage_path ~ '^tenants/[0-9a-f-]{36}/receipts/[0-9]{4}/[A-Z0-9-]{1,30}\.pdf$'),
  size_bytes   int NOT NULL CHECK (size_bytes > 0),
  verify_code  text NOT NULL,                           -- keyed hash in the QR: proves the receipt came from this station
  rendered_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES app.receipts (tenant_id, id),
  CHECK (position(tenant_id::text in storage_path) = 9)
);
SELECT app.enable_tenant_rls('app.receipt_documents');
REVOKE UPDATE, DELETE ON app.receipt_documents FROM app_rw;
REVOKE ALL ON app.receipt_documents FROM platform_rw;

-- erase helper: + receipt_documents (before receipts)
CREATE OR REPLACE FUNCTION app.erase_station_security_rows(p_tenant uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, pg_temp AS $$
BEGIN
  PERFORM set_config('app.erasing_tenant', p_tenant::text, true);
  DELETE FROM app.audit_logs             WHERE tenant_id = p_tenant;
  DELETE FROM app.audit_heads            WHERE tenant_id = p_tenant;
  DELETE FROM app.outbox                 WHERE tenant_id = p_tenant;
  DELETE FROM app.idempotency_keys       WHERE tenant_id = p_tenant;
  DELETE FROM app.password_resets        WHERE tenant_id = p_tenant;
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
